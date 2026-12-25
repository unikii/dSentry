package smartctl

import (
	"bufio"
	"context"
	"fmt"
	"os"
	"os/exec"
	"runtime"
	"strings"
	"time"
)

const osInfoCmdTimeout = 5 * time.Second

func GetHostname() string {
	name, err := os.Hostname()
	if err != nil {
		return "unknown"
	}
	return name
}

func GetOSInfo() string {
	switch runtime.GOOS {
	case "linux":
		return getLinuxOSInfo()
	case "darwin":
		return getDarwinOSInfo()
	case "windows":
		return getWindowsOSInfo()
	default:
		return runtime.GOOS
	}
}

func getLinuxOSInfo() string {
	data, err := os.ReadFile("/etc/os-release")
	if err != nil {
		return "linux"
	}
	return parseLinuxOSRelease(string(data))
}

func parseLinuxOSRelease(content string) string {
	var name, version string
	scanner := bufio.NewScanner(strings.NewReader(content))
	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())
		switch {
		case strings.HasPrefix(line, "ID="):
			name = unquote(strings.TrimPrefix(line, "ID="))
		case strings.HasPrefix(line, "VERSION_ID="):
			version = unquote(strings.TrimPrefix(line, "VERSION_ID="))
		}
	}
	if name != "" && version != "" {
		return fmt.Sprintf("%s %s", titleCase(name), version)
	}
	if name != "" {
		return titleCase(name)
	}
	return "linux"
}

func titleCase(s string) string {
	if len(s) == 0 {
		return s
	}
	return strings.ToUpper(s[:1]) + s[1:]
}

func getDarwinOSInfo() string {
	ctx, cancel := context.WithTimeout(context.Background(), osInfoCmdTimeout)
	defer cancel()
	out, err := exec.CommandContext(ctx, "sw_vers", "-productName").Output()
	if err != nil {
		return "macos"
	}
	name := strings.TrimSpace(string(out))
	ctx2, cancel2 := context.WithTimeout(context.Background(), osInfoCmdTimeout)
	defer cancel2()
	verOut, err := exec.CommandContext(ctx2, "sw_vers", "-productVersion").Output()
	if err != nil {
		return name
	}
	version := strings.TrimSpace(string(verOut))
	return name + " " + version
}

func getWindowsOSInfo() string {
	ctx, cancel := context.WithTimeout(context.Background(), osInfoCmdTimeout)
	defer cancel()
	out, err := exec.CommandContext(ctx, "cmd", "/c", "ver").Output()
	if err != nil {
		return "windows"
	}
	return parseWindowsVersion(string(out))
}

// parseWindowsVersion extracts the version from `cmd /c ver` output such as
// "Microsoft Windows [Version 10.0.22631.4169]" (or localized equivalents).
func parseWindowsVersion(out string) string {
	line := strings.TrimSpace(out)
	start := strings.IndexByte(line, '[')
	end := strings.IndexByte(line, ']')
	if start >= 0 && end > start+1 {
		inner := strings.TrimSpace(line[start+1 : end])
		// Take the last whitespace-delimited token (the dotted version string)
		// so localized labels like "Version", "版本", "Versión" all work.
		fields := strings.Fields(inner)
		if len(fields) > 0 {
			ver := strings.TrimRight(fields[len(fields)-1], ".")
			if ver != "" {
				return "Windows " + ver
			}
		}
	}
	return "windows"
}

func unquote(s string) string {
	s = strings.TrimSpace(s)
	if len(s) >= 2 && ((s[0] == '"' && s[len(s)-1] == '"') || (s[0] == '\'' && s[len(s)-1] == '\'')) {
		return s[1 : len(s)-1]
	}
	return s
}
