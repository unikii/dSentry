package smartctl

import "testing"

func TestParseWindowsVersion(t *testing.T) {
	cases := []struct {
		in   string
		want string
	}{
		{"\r\nMicrosoft Windows [Version 10.0.22631.4169]\r\n", "Windows 10.0.22631.4169"},
		{"Microsoft Windows [版本 10.0.26100.1742]", "Windows 10.0.26100.1742"},
		{"unexpected output", "windows"},
	}
	for _, tc := range cases {
		if got := parseWindowsVersion(tc.in); got != tc.want {
			t.Errorf("parseWindowsVersion(%q) = %q, want %q", tc.in, got, tc.want)
		}
	}
}

func TestParseLinuxOSRelease(t *testing.T) {
	if got := parseLinuxOSRelease("ID='arch'\n"); got != "Arch" {
		t.Fatalf("rolling distro = %q, want Arch", got)
	}
	if got := parseLinuxOSRelease("ID=ubuntu\nVERSION_ID=\"24.04\"\n"); got != "Ubuntu 24.04" {
		t.Fatalf("ubuntu = %q, want Ubuntu 24.04", got)
	}
}
