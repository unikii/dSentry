//go:build linux

package scanner

import (
	"os"
	"path/filepath"
	"strings"
)

func DevicePrefix() string {
	return "/dev/"
}

func (s *Scanner) wwnFallback(deviceName string) string {
	// Resolve symlinks (e.g. /dev/disk/by-id/...) down to the kernel block name.
	resolvedName := deviceName
	if resolved, err := filepath.EvalSymlinks(fullDevicePath(deviceName)); err == nil {
		resolvedName = trimDevicePrefix(resolved)
	}
	wwidPath := filepath.Join("/sys/class/block", resolvedName, "device", "wwid")
	data, err := os.ReadFile(wwidPath)
	if err != nil {
		return s.wwnFromUdev(resolvedName)
	}
	wwn := strings.ToLower(strings.TrimSpace(string(data)))
	if strings.HasPrefix(wwn, "naa.") {
		// Match formatWWN / udev E:ID_WWN ("0x...") so DeviceHash stays stable
		// regardless of whether WWN came from smartctl, sysfs, or udev.
		wwn = "0x" + strings.TrimPrefix(wwn, "naa.")
	}
	if wwn != "" {
		return wwn
	}
	return s.wwnFromUdev(resolvedName)
}

func (s *Scanner) wwnFromUdev(deviceName string) string {
	devNo, err := os.ReadFile(filepath.Join("/sys/class/block", deviceName, "dev"))
	if err != nil {
		return ""
	}

	udevID := "b" + strings.TrimSpace(string(devNo))
	udevBytes, err := os.ReadFile(filepath.Join("/run/udev/data/", udevID))
	if err != nil {
		return ""
	}

	for _, line := range strings.Split(string(udevBytes), "\n") {
		if strings.HasPrefix(line, "E:ID_WWN=") {
			return strings.ToLower(strings.TrimPrefix(line, "E:ID_WWN="))
		}
	}

	return ""
}
