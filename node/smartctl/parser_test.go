package smartctl

import "testing"

func TestComputeMetaHashIncludesHealthStatus(t *testing.T) {
	meta := &DeviceMeta{
		DeviceHash:           "device",
		ModelName:            "model",
		SMARTStatus:          0,
		SMARTThresholdStatus: 0,
	}
	passed := ComputeMetaHash(meta)

	meta.SMARTThresholdStatus = 1
	warning := ComputeMetaHash(meta)
	if passed == warning {
		t.Fatal("threshold status change did not change metadata hash")
	}

	meta.SMARTThresholdStatus = 0
	meta.SMARTStatus = 1
	failed := ComputeMetaHash(meta)
	if passed == failed {
		t.Fatal("SMART status change did not change metadata hash")
	}
}

func TestATABytesPerLBAUsesLogicalBlockSize(t *testing.T) {
	if got := ataBytesPerLBA(&SmartctlOutput{LogicalBlockSize: 4096}); got != 4096 {
		t.Fatalf("expected 4096, got %d", got)
	}
	if got := ataBytesPerLBA(&SmartctlOutput{}); got != 512 {
		t.Fatalf("expected 512 fallback, got %d", got)
	}
}

func TestComputeDeviceHashUsesFallbackIdentity(t *testing.T) {
	output := &SmartctlOutput{ModelName: "same model"}
	first := ComputeDeviceHash(output, "/dev/disk1")
	second := ComputeDeviceHash(output, "/dev/disk2")
	if first == second {
		t.Fatal("fallback identities produced the same device hash")
	}
}

func TestNVMEMaxDataTransferSizeConvertsPagesToBytes(t *testing.T) {
	pages := 32
	output := &SmartctlOutput{
		ModelName:                "nvme-model",
		SerialNumber:             "nvme-serial",
		NVMeMaxDataTransferPages: &pages,
	}
	meta, err := (&NVMEParser{}).ParseMeta(output)
	if err != nil {
		t.Fatal(err)
	}
	if meta.NVMEMaxDataTransferSize == nil {
		t.Fatal("maximum data transfer size was not populated")
	}
	if want := 32 * 4096; *meta.NVMEMaxDataTransferSize != want {
		t.Fatalf("maximum data transfer size = %d, want %d bytes", *meta.NVMEMaxDataTransferSize, want)
	}
}

func TestSCSISSDMetaEstimatesTBW(t *testing.T) {
	usedPct := 10
	writtenGB := 100.0
	output := &SmartctlOutput{
		ModelName:            "scsi-ssd",
		SerialNumber:         "scsi-serial",
		SCSIPctUsedEndurance: &usedPct,
		SCSIErrorCounters: &SCSIErrorCounters{
			Write: &SCSIErrorCountersEntry{
				GigabytesProcessed: &SCSIGigabytes{Value: writtenGB, Units: "GB"},
			},
		},
	}
	meta, err := (&SCSISSDParser{}).ParseMeta(output)
	if err != nil {
		t.Fatal(err)
	}
	if meta.SSDTBWWarranty == nil {
		t.Fatal("SCSI SSD TBW warranty was not estimated")
	}
	want := int64(writtenGB * 1_000_000_000 * 100 / float64(usedPct))
	if *meta.SSDTBWWarranty != want {
		t.Fatalf("TBW = %d, want %d", *meta.SSDTBWWarranty, want)
	}
}

func TestExtractTemperatureNeverReturnsInvertedNormalizedValue(t *testing.T) {
	// Attribute 194 with normalized Value=67 (100 - 33C) and packed 48-bit Raw.Value
	// whose lowest byte is 33C, and an unparseable Raw.String.
	attr := &ATASMARTAttribute{
		ID:    194,
		Value: 67,
		Raw: struct {
			Value  int64  `json:"value"`
			String string `json:"string"`
		}{Value: 163210330145, String: "N/A"}, // 163210330145 & 0xFF == 33
	}
	if got := extractTemperatureFromAttr(attr); got != 33 {
		t.Fatalf("extractTemperatureFromAttr = %d, want 33 (not normalized 67)", got)
	}
}

func TestNVMeTBWLargeWritesNoOverflow(t *testing.T) {
	// 250_000_000 data units = 128 TB written at 1% used -> 12.8 PB rated TBW;
	// int64(totalWritten)*100 would overflow int64 without float64 division.
	output := &SmartctlOutput{
		ModelName:    "enterprise-nvme",
		SerialNumber: "SN-LARGE",
		NVMESMARTHealth: &NVMESMARTHealth{
			DataUnitsWritten: 250_000_000,
			PercentageUsed:   1,
		},
	}
	meta, err := (&NVMEParser{}).ParseMeta(output)
	if err != nil {
		t.Fatal(err)
	}
	if meta.SSDTBWWarranty == nil || *meta.SSDTBWWarranty <= 0 {
		t.Fatalf("expected positive TBW without int64 overflow, got %v", meta.SSDTBWWarranty)
	}
}

func TestSCSINormalizeMapsLegacyVendorAndRevision(t *testing.T) {
	output := &SmartctlOutput{
		Device:   DeviceInfo{Protocol: "SCSI"},
		Vendor:   "SEAGATE",
		Revision: "MS03",
	}
	output.Normalize()
	meta, err := (&SCSIHDDParser{}).ParseMeta(output)
	if err != nil {
		t.Fatal(err)
	}
	if meta.Vendor != "SEAGATE" || meta.FirmwareVersion != "MS03" {
		t.Fatalf("got vendor=%q fw=%q, want SEAGATE / MS03", meta.Vendor, meta.FirmwareVersion)
	}
}

func TestComputeDeviceHashPrefersLogicalUnitIDOverFallback(t *testing.T) {
	output := &SmartctlOutput{
		ModelName:     "SCSI DISK",
		LogicalUnitID: "0x5000c500deadbeef",
	}
	h1 := ComputeDeviceHash(output, "host:/dev/sda")
	h2 := ComputeDeviceHash(output, "host:/dev/sdb")
	if h1 != h2 {
		t.Fatal("LogicalUnitID should take precedence over OS-specific fallback")
	}
}
