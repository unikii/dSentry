package scanner

import (
	"context"
	"encoding/json"
	"fmt"
	"log"
	"os/exec"
	"sort"
	"strings"
	"time"

	"github.com/unikii/dsentry/node/config"
	"github.com/unikii/dsentry/node/logutil"
	"github.com/unikii/dsentry/node/smartctl"
)

type Scanner struct {
	Config *config.Config
}

type ScannedDevice struct {
	DeviceName string
	DeviceType string
	// Skipped is true when the disk was present in smartctl --scan, but
	// querying SMART data failed transiently or was skipped due to standby/sleep
	// power mode (-n standby). The loop treats skipped disks as still attached
	// so it does not emit false device_missing alerts.
	Skipped    bool
	RawOutput  []byte
	Parsed     *smartctl.ParsedOutput
	Meta       *smartctl.DeviceMeta
	MetaHash   string
	DeviceHash string
}

func New(cfg *config.Config) *Scanner {
	return &Scanner{Config: cfg}
}

const (
	smartctlTimeout   = 120 * time.Second
	smartctlWaitDelay = 5 * time.Second
)

type ScanDevice struct {
	Name string `json:"name"`
	Type string `json:"type"`
}

type ScanResult struct {
	Devices []ScanDevice `json:"devices"`
}

func (s *Scanner) RunSmartctlScanContext(parent context.Context) ([]ScannedDevice, error) {
	bin := s.Config.Commands.SmartctlBin
	args, err := splitCommandArgs(s.Config.Commands.MetricsScanArgs)
	if err != nil {
		return nil, fmt.Errorf("parse scan arguments: %w", err)
	}

	ctx, cancel := context.WithTimeout(parent, smartctlTimeout)
	defer cancel()
	cmd := exec.CommandContext(ctx, bin, args...)
	cmd.WaitDelay = smartctlWaitDelay
	output, cmdErr := cmd.Output()
	if parent.Err() != nil {
		return nil, parent.Err()
	}

	// smartctl --scan / --scan-open can exit non-zero when one bridge or
	// controller fails while still emitting valid JSON for all other drives.
	var scanResult ScanResult
	if len(output) > 0 {
		if err := json.Unmarshal(output, &scanResult); err == nil {
			devices := groupScannedDevices(scanResult, s.Config.Devices)
			devices = s.resolveDarwinIOServiceDevices(parent, devices)
			return devices, nil
		} else if cmdErr == nil {
			return nil, fmt.Errorf("parsing scan output: %w", err)
		}
	}
	if cmdErr != nil {
		return nil, fmt.Errorf("smartctl scan failed: %w", cmdErr)
	}

	devices := groupScannedDevices(scanResult, s.Config.Devices)
	devices = s.resolveDarwinIOServiceDevices(parent, devices)

	return devices, nil
}

func (s *Scanner) PopulateDeviceInfoContext(parent context.Context, devices []ScannedDevice) ([]ScannedDevice, error) {
	waitDur := time.Duration(s.Config.Commands.SmartctlWait) * time.Second
	for i := range devices {
		if err := parent.Err(); err != nil {
			return devices, err
		}
		if i > 0 && waitDur > 0 {
			timer := time.NewTimer(waitDur)
			select {
			case <-parent.Done():
				timer.Stop()
				return devices, parent.Err()
			case <-timer.C:
			}
		}
		d := &devices[i]

		rawOutput, err := s.RunSmartctlXallContext(parent, d.DeviceName, d.DeviceType)
		if err != nil {
			d.Skipped = true
			log.Printf("Warning: skipping %s (%s): smartctl xall failed: %v", d.DeviceName, d.DeviceType, err)
			continue
		}
		d.RawOutput = rawOutput

		if smartctl.IsStandbyOutput(rawOutput) {
			d.Skipped = true
			logutil.Debugf("Skipping %s (%s): drive is in standby/sleep mode", d.DeviceName, d.DeviceType)
			continue
		}

		parsed, err := smartctl.ParseOutput(rawOutput)
		if err != nil {
			d.Skipped = true
			log.Printf("Warning: skipping %s: parsing SMART output failed: %v", d.DeviceName, err)
			continue
		}
		output := parsed.Output

		if output.ModelName == "" && output.SerialNumber == "" {
			d.Skipped = true
			log.Printf("Warning: skipping %s: SMART output has no identifying information", d.DeviceName)
			continue
		}

		// Do not use host-side sysfs WWID fallback for multi-disk RAID controller
		// types: all drives behind /dev/bus/0 or /dev/sda share one controller path.
		wwnFallback := ""
		if !isMultiDiskRAIDType(d.DeviceType) {
			wwnFallback = s.wwnFallback(d.DeviceName)
		}
		serial := strings.TrimSpace(output.SerialNumber)
		if wwnFallback == "" && (serial == "" || serial == "000000000000") && output.WWN == nil && output.LogicalUnitID == "" {
			// Firmware exposed no serial, WWN, or logical unit identifier.
			// Scope the path fallback to this host (and RAID slot/type) so two
			// drives without serials do not collide on one hash.
			wwnFallback = fallbackDeviceIdentity(smartctl.GetHostname(), d.DeviceName, d.DeviceType)
		}

		meta, err := parsed.Parser.ParseMeta(output)
		if err != nil {
			log.Printf("Warning: skipping %s: SMART metadata parse failed: %v", d.DeviceName, err)
			continue
		}

		meta.DeviceName = d.DeviceName

		d.Parsed = parsed
		d.Meta = meta
		d.DeviceHash = smartctl.ComputeDeviceHash(output, wwnFallback)
		meta.DeviceHash = d.DeviceHash
		d.MetaHash = smartctl.ComputeMetaHash(meta)
		logutil.Debugf("Device metadata: name=%q, protocol=%s, model=%q, serial_present=%v, capacity_bytes=%d, device_hash=%s, meta_hash=%s",
			d.DeviceName, meta.Protocol, meta.ModelName, meta.SerialNumber != "", meta.TotalCapacityBytes, d.DeviceHash, d.MetaHash)
	}
	if err := parent.Err(); err != nil {
		return devices, err
	}

	return devices, nil
}

func fullDevicePath(deviceName string) string {
	if strings.HasPrefix(deviceName, "/") || strings.HasPrefix(deviceName, "IOService:") {
		return deviceName
	}
	return DevicePrefix() + deviceName
}

func isMultiDiskRAIDType(deviceType string) bool {
	lower := strings.ToLower(deviceType)
	for _, prefix := range []string{
		"megaraid", "3ware", "areca", "cciss", "aacraid", "hpt",
		"sssraid", "intelliprop", "jmb39x", "jms56x",
	} {
		if strings.Contains(lower, prefix) {
			return true
		}
	}
	return false
}

func fallbackSmartctlArgs(fullName, deviceType string, includeJSON bool) []string {
	args := []string{"-a"}
	if includeJSON {
		args = append(args, "--json")
	}
	if deviceType != "" && deviceType != "scsi" && deviceType != "ata" {
		args = append(args, "--device", deviceType)
	}
	return append(args, fullName)
}

func (s *Scanner) RunSmartctlXallContext(parent context.Context, deviceName, deviceType string) ([]byte, error) {
	bin := s.Config.Commands.SmartctlBin
	fullName := fullDevicePath(deviceName)
	args, err := s.smartctlArgs(deviceName, deviceType, true)
	if err != nil {
		return nil, err
	}

	ctx, cancel := context.WithTimeout(parent, smartctlTimeout)
	defer cancel()
	cmd := exec.CommandContext(ctx, bin, args...)
	cmd.WaitDelay = smartctlWaitDelay
	// smartctl exits non-zero on failing drives (or unreadable error logs)
	// while still emitting usable JSON, so the error is only reported when
	// the output turns out to be unusable.
	output, primaryErr := cmd.Output()
	if parent.Err() != nil {
		return nil, parent.Err()
	}
	// Do not spend a second 120s timeout on a disk that already hung.
	if ctx.Err() != nil {
		return nil, fmt.Errorf("smartctl timed out for %s: %w", deviceName, ctx.Err())
	}

	if len(output) > 0 {
		var check json.RawMessage
		if json.Unmarshal(output, &check) == nil {
			return output, nil
		}
	}

	// fallback: retry with -a (preserving --device for RAID/USB bridge types)
	ctx2, cancel2 := context.WithTimeout(parent, smartctlTimeout)
	defer cancel2()
	fbCmd := exec.CommandContext(ctx2, bin, fallbackSmartctlArgs(fullName, deviceType, true)...)
	fbCmd.WaitDelay = smartctlWaitDelay
	output2, fbErr := fbCmd.Output()
	if parent.Err() != nil {
		return nil, parent.Err()
	}

	var check2 json.RawMessage
	if err := json.Unmarshal(output2, &check2); err != nil {
		if primaryErr != nil {
			return nil, fmt.Errorf("smartctl failed for %s: %w (fallback -a also produced no valid JSON)", deviceName, primaryErr)
		}
		if fbErr != nil && len(output2) == 0 {
			return nil, fmt.Errorf("smartctl fallback failed for %s: %w", deviceName, fbErr)
		}
		return nil, fmt.Errorf("smartctl produced no valid JSON for %s", deviceName)
	}

	return output2, nil
}

func (s *Scanner) RunSmartctlPlainContext(parent context.Context, deviceName, deviceType string) ([]byte, error) {
	bin := s.Config.Commands.SmartctlBin
	fullName := fullDevicePath(deviceName)
	args, err := s.smartctlArgs(deviceName, deviceType, false)
	if err != nil {
		return nil, err
	}

	ctx, cancel := context.WithTimeout(parent, smartctlTimeout)
	defer cancel()
	cmd := exec.CommandContext(ctx, bin, args...)
	cmd.WaitDelay = smartctlWaitDelay
	stdout, primaryErr := cmd.Output()
	if parent.Err() != nil {
		return nil, parent.Err()
	}
	if ctx.Err() != nil {
		return nil, fmt.Errorf("smartctl plain timed out for %s: %w", deviceName, ctx.Err())
	}
	if len(stdout) > 0 {
		return stdout, nil
	}

	// fallback: -a (preserving --device for RAID/USB bridge types)
	ctx2, cancel2 := context.WithTimeout(parent, smartctlTimeout)
	defer cancel2()
	fbCmd := exec.CommandContext(ctx2, bin, fallbackSmartctlArgs(fullName, deviceType, false)...)
	fbCmd.WaitDelay = smartctlWaitDelay
	stdout2, fbErr := fbCmd.Output()
	if parent.Err() != nil {
		return nil, parent.Err()
	}
	if len(stdout2) == 0 {
		if primaryErr != nil {
			return nil, fmt.Errorf("smartctl failed for %s: %w (fallback -a also produced no output)", deviceName, primaryErr)
		}
		if fbErr != nil {
			return nil, fmt.Errorf("smartctl plain fallback failed for %s: %w", deviceName, fbErr)
		}
		return nil, fmt.Errorf("smartctl plain produced no output for %s", deviceName)
	}

	return stdout2, nil
}

// smartctlArgs keeps JSON and plain-text collection on the same command path.
// The configured arguments are shared; plain-text collection only removes JSON
// flags (including combined short flags like -xj) before adding device args.
func (s *Scanner) smartctlArgs(deviceName, deviceType string, includeJSON bool) ([]string, error) {
	fullName := fullDevicePath(deviceName)
	args, err := splitCommandArgs(s.Config.GetCommandMetricsSmartArgs(fullName))
	if err != nil {
		return nil, fmt.Errorf("parse SMART arguments: %w", err)
	}

	if !includeJSON {
		args = stripJSONFlags(args)
	}

	if deviceType != "" && deviceType != "scsi" && deviceType != "ata" {
		args = append(args, "--device", deviceType)
	}
	return append(args, fullName), nil
}

func stripJSONFlags(args []string) []string {
	plainArgs := make([]string, 0, len(args))
	for i := 0; i < len(args); i++ {
		arg := args[i]
		if arg == "--json" || arg == "-j" || strings.HasPrefix(arg, "--json=") {
			continue
		}
		// Never mutate flags that take an immediate argument (e.g. -dusbjmicron).
		if strings.HasPrefix(arg, "-d") || strings.HasPrefix(arg, "-T") || strings.HasPrefix(arg, "-n") || strings.HasPrefix(arg, "-l") {
			plainArgs = append(plainArgs, arg)
			continue
		}
		if len(arg) > 2 && arg[0] == '-' && arg[1] != '-' && strings.ContainsRune(arg[1:], 'j') {
			trimmed := "-" + strings.ReplaceAll(arg[1:], "j", "")
			if trimmed != "-" {
				plainArgs = append(plainArgs, trimmed)
			}
			continue
		}
		plainArgs = append(plainArgs, arg)
	}
	return plainArgs
}

func trimDevicePrefix(path string) string {
	prefix := DevicePrefix()
	if prefix == "" {
		return path
	}
	if len(path) >= len(prefix) && strings.EqualFold(path[:len(prefix)], prefix) {
		return path[len(prefix):]
	}
	return path
}

// groupScannedDevices applies the configured device overrides to a scan
// result: ignored devices are dropped, typed overrides replace the scanned
// entry with one device per type (RAID disks behind a controller), and an
// override for a device the scan missed is added with the conservative
// default type "ata".
func groupScannedDevices(scanResult ScanResult, overrides []config.DeviceOverride) []ScannedDevice {
	grouped := make(map[string][]ScannedDevice)

	for _, d := range scanResult.Devices {
		deviceName := trimDevicePrefix(d.Name)
		devicePath := strings.ToLower(fullDevicePath(deviceName))

		grouped[devicePath] = append(grouped[devicePath], ScannedDevice{
			DeviceName: deviceName,
			DeviceType: d.Type,
		})
	}

	for _, override := range overrides {
		displayName := trimDevicePrefix(override.Device)
		overridePath := strings.ToLower(fullDevicePath(displayName))

		if override.Ignore {
			delete(grouped, overridePath)
			continue
		}

		if len(override.Type) > 0 {
			newGroup := make([]ScannedDevice, 0, len(override.Type))
			for _, dt := range override.Type {
				newGroup = append(newGroup, ScannedDevice{
					DeviceName: displayName,
					DeviceType: dt,
				})
			}
			grouped[overridePath] = newGroup
		} else {
			if _, exists := grouped[overridePath]; !exists {
				grouped[overridePath] = []ScannedDevice{{
					DeviceName: displayName,
					DeviceType: "ata",
				}}
			}
		}
	}

	keys := make([]string, 0, len(grouped))
	for k := range grouped {
		keys = append(keys, k)
	}
	sort.Strings(keys)

	var devices []ScannedDevice
	for _, k := range keys {
		devices = append(devices, grouped[k]...)
	}
	return devices
}

// fallbackDeviceIdentity scopes a path-only disk identity to the host (and
// RAID device type when applicable). It is only used when SMART reports no
// serial, WWN, or logical unit identifier.
func fallbackDeviceIdentity(hostname, deviceName, deviceType string) string {
	host := strings.ToLower(strings.TrimSpace(hostname))
	device := strings.ToLower(strings.TrimSpace(deviceName))
	if isMultiDiskRAIDType(deviceType) {
		device += ":" + strings.ToLower(strings.TrimSpace(deviceType))
	}
	if host == "" || host == "unknown" {
		return device
	}
	return host + ":" + device
}
