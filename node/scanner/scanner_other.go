//go:build !linux && !darwin && !windows

package scanner

func DevicePrefix() string {
	return "/dev/"
}

func (s *Scanner) wwnFallback(deviceName string) string {
	return ""
}
