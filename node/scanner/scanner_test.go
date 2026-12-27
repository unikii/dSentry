package scanner

import (
	"reflect"
	"testing"

	"github.com/unikii/dsentry/node/config"
)

func TestFallbackDeviceIdentityIncludesHostname(t *testing.T) {
	a := fallbackDeviceIdentity("host-a", "/dev/sda", "sat")
	b := fallbackDeviceIdentity("host-b", "/dev/sda", "sat")
	if a == b {
		t.Fatalf("fallback identity must differ across hosts, got %q", a)
	}
	if a != "host-a:/dev/sda" {
		t.Fatalf("unexpected fallback identity: %q", a)
	}
	if got := fallbackDeviceIdentity("", "/dev/sda", "sat"); got != "/dev/sda" {
		t.Fatalf("empty hostname should fall back to the device path, got %q", got)
	}
	// Multi-disk RAID controller paths must distinguish slots via deviceType.
	r0 := fallbackDeviceIdentity("host-a", "bus/0", "megaraid,0")
	r1 := fallbackDeviceIdentity("host-a", "bus/0", "megaraid,1")
	if r0 == r1 {
		t.Fatalf("RAID slots collided on fallback identity %q", r0)
	}
}

func TestStripJSONFlagsHandlesCombinedShortFlags(t *testing.T) {
	got := stripJSONFlags([]string{"-xj", "--json=o", "-j", "-a", "-T", "permissive"})
	want := []string{"-x", "-a", "-T", "permissive"}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("stripJSONFlags() = %#v, want %#v", got, want)
	}
}

func TestFullDevicePathPreservesIOService(t *testing.T) {
	if got := fullDevicePath("IOService:/AppleARMPE/disk0"); got != "IOService:/AppleARMPE/disk0" {
		t.Fatalf("fullDevicePath(IOService) = %q", got)
	}
}

func TestIsMultiDiskRAIDType(t *testing.T) {
	for _, raid := range []string{"megaraid,0", "cciss,1", "areca,2/1", "3ware,0", "aacraid,0,0,1"} {
		if !isMultiDiskRAIDType(raid) {
			t.Fatalf("expected %q to be classified as multi-disk RAID", raid)
		}
	}
	for _, nonRaid := range []string{"sat", "sat,auto", "sat,12", "nvme,0x1", "usbjmicron,0"} {
		if isMultiDiskRAIDType(nonRaid) {
			t.Fatalf("did not expect %q to be classified as multi-disk RAID", nonRaid)
		}
	}
}

func TestStripJSONFlagsPreservesDeviceOptionValue(t *testing.T) {
	got := stripJSONFlags([]string{"-x", "-dusbjmicron", "--json", "-j"})
	want := []string{"-x", "-dusbjmicron"}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("stripJSONFlags() = %#v, want %#v", got, want)
	}
}

func TestGroupScannedDevicesNormalizesDevPrefix(t *testing.T) {
	scan := ScanResult{
		Devices: []ScanDevice{
			{Name: "/dev/sda", Type: "sat"},
			{Name: "/dev/sdb", Type: "sat"},
		},
	}
	overrides := []config.DeviceOverride{
		{Device: "sda", Ignore: true},
	}
	got := groupScannedDevices(scan, overrides)
	if len(got) != 1 || got[0].DeviceName != "sdb" {
		t.Fatalf("groupScannedDevices() = %+v, want only sdb", got)
	}
}
