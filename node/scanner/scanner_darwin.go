//go:build darwin

package scanner

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"

	"github.com/unikii/dsentry/node/logutil"
)

func DevicePrefix() string {
	return "/dev/"
}

func (s *Scanner) wwnFallback(deviceName string) string {
	return ""
}

func (s *Scanner) resolveDarwinIOServiceDevices(parent context.Context, devices []ScannedDevice) []ScannedDevice {
	needsFix := false
	for _, d := range devices {
		if strings.HasPrefix(d.DeviceName, "IOService:") {
			needsFix = true
			break
		}
	}
	if !needsFix {
		return devices
	}

	fallback, err := s.enumerateDarwinDisks(parent)
	if err != nil || len(fallback) == 0 {
		logutil.Debugf("Warning: failed to enumerate macOS disks, keeping scan results: %v", err)
		return devices
	}
	// Re-apply configured device overrides (ignore / RAID / custom types)
	// against the enumerated disks.
	scanDevices := make([]ScanDevice, 0, len(fallback))
	for _, d := range fallback {
		scanDevices = append(scanDevices, ScanDevice{
			Name: DevicePrefix() + d.DeviceName,
			Type: d.DeviceType,
		})
	}
	return groupScannedDevices(ScanResult{Devices: scanDevices}, s.Config.Devices)
}

var reWholeDisk = regexp.MustCompile(`^disk\d+$`)

func (s *Scanner) enumerateDarwinDisks(parent context.Context) ([]ScannedDevice, error) {
	matches, err := filepath.Glob("/dev/disk[0-9]*")
	if err != nil {
		return nil, fmt.Errorf("glob /dev/disk*: %w", err)
	}
	if len(matches) == 0 {
		return nil, fmt.Errorf("no /dev/disk* entries found")
	}

	// Query diskutil once for the whole scan instead of spawning it per device.
	// If diskutil fails (physical == nil), fall back to probing all whole disks.
	physical := physicalDarwinDisks(parent)

	bin := s.Config.Commands.SmartctlBin
	var devices []ScannedDevice

	for _, disk := range matches {
		base := filepath.Base(disk)
		if !reWholeDisk.MatchString(base) {
			continue
		}

		if physical != nil && !physical[base] {
			continue
		}

		ctx, cancel := context.WithTimeout(parent, smartctlTimeout)
		cmd := exec.CommandContext(ctx, bin, "-i", "--json", disk)
		output, cmdErr := cmd.Output()
		cancel()
		if parent.Err() != nil {
			return nil, parent.Err()
		}
		// smartctl may exit non-zero (e.g. exit bit 2 on Apple Silicon) while
		// still emitting valid JSON; parse stdout whenever it is non-empty.
		if len(output) == 0 {
			if cmdErr != nil {
				continue
			}
			continue
		}

		var info struct {
			SmartSupport struct {
				Available bool `json:"available"`
			} `json:"smart_support"`
			Device struct {
				Type     string `json:"type"`
				Protocol string `json:"protocol"`
			} `json:"device"`
			ModelName    string `json:"model_name"`
			SerialNumber string `json:"serial_number"`
		}
		if err := json.Unmarshal(output, &info); err != nil {
			continue
		}
		// Some NVMe controllers and older smartctl versions omit smart_support
		// while still exposing full NVMe SMART health logs.
		isNVMe := strings.EqualFold(info.Device.Protocol, "nvme") || strings.EqualFold(info.Device.Type, "nvme")
		if !info.SmartSupport.Available && !(isNVMe && (info.ModelName != "" || info.SerialNumber != "")) {
			continue
		}

		deviceType := info.Device.Type
		if deviceType == "" {
			deviceType = "ata"
		}

		devices = append(devices, ScannedDevice{
			DeviceName: base,
			DeviceType: deviceType,
		})
	}

	if len(devices) == 0 {
		return nil, fmt.Errorf("no SMART-capable disks found")
	}

	return devices, nil
}

// physicalDarwinDisks returns the set of whole-disk identifiers (for example
// "disk0") that `diskutil list` reports as physical media. It runs diskutil
// once per scan so enumeration does not spawn a process per device.
func physicalDarwinDisks(parent context.Context) map[string]bool {
	ctx, cancel := context.WithTimeout(parent, smartctlTimeout)
	defer cancel()

	out, err := exec.CommandContext(ctx, "diskutil", "list").Output()
	if err != nil {
		return nil
	}

	physical := make(map[string]bool)
	sc := bufio.NewScanner(strings.NewReader(string(out)))
	for sc.Scan() {
		line := sc.Text()
		if !strings.HasPrefix(line, "/dev/") || !strings.Contains(line, "physical") {
			continue
		}
		// "/dev/disk0 (internal, physical):" -> "disk0"
		id := strings.TrimPrefix(line, "/dev/")
		if i := strings.IndexAny(id, " \t("); i >= 0 {
			id = id[:i]
		}
		if reWholeDisk.MatchString(id) {
			physical[id] = true
		}
	}
	return physical
}
