package thresholds

import "testing"

func TestNvmeTemperatureThresholds(t *testing.T) {
	health := &NvmeHealthInput{
		Temperature:               80,
		WarnCompTempThreshold:     75,
		CriticalCompTempThreshold: 85,
		AvailableSpare:            100,
		AvailableSpareThreshold:   10,
	}

	results, overall := ComputeNvmeAttributeStatuses(health)
	if results["temperature"].Status != AttrStatusWarning {
		t.Fatalf("expected warning, got %q", results["temperature"].Status)
	}
	if overall != SMARTThresholdStatusWarning {
		t.Fatalf("expected overall warning, got %d", overall)
	}

	health.Temperature = 90
	results, overall = ComputeNvmeAttributeStatuses(health)
	if results["temperature"].Status != AttrStatusFailed {
		t.Fatalf("expected failure, got %q", results["temperature"].Status)
	}
	if overall != SMARTThresholdStatusFailed {
		t.Fatalf("expected overall failure, got %d", overall)
	}
}

func TestAtaCriticalExceedingObservedBucketsFails(t *testing.T) {
	attrs := map[int]*AtaAttrInput{
		5: {Value: 100, RawValue: 100000, RawString: "100000"},
	}
	results, overall := ComputeAtaAttributeStatuses(attrs)
	if results["5"].Status != AttrStatusFailed || overall != SMARTThresholdStatusFailed {
		t.Fatalf("expected attr 5=100000 to fail, got status=%q overall=%d", results["5"].Status, overall)
	}

	// Normalized critical attribute (184) below lowest observed bucket also fails.
	attrsNorm := map[int]*AtaAttrInput{
		184: {Value: 80, RawValue: 20, RawString: "20"},
	}
	results, overall = ComputeAtaAttributeStatuses(attrsNorm)
	if results["184"].Status != AttrStatusFailed || overall != SMARTThresholdStatusFailed {
		t.Fatalf("expected attr 184 normalized=80 to fail, got status=%q overall=%d", results["184"].Status, overall)
	}
}

func TestAtaWhenFailedJsonValues(t *testing.T) {
	// smartctl --json emits "now" / "past" for when_failed.
	attrsNow := map[int]*AtaAttrInput{
		177: {Value: 1, RawValue: 99, WhenFailed: "now"},
	}
	results, overall := ComputeAtaAttributeStatuses(attrsNow)
	if results["177"].Status != AttrStatusFailed || overall != SMARTThresholdStatusFailed {
		t.Fatalf("when_failed=now should fail, got %+v overall=%d", results["177"], overall)
	}

	attrsPast := map[int]*AtaAttrInput{
		177: {Value: 50, RawValue: 10, WhenFailed: "past"},
	}
	results, overall = ComputeAtaAttributeStatuses(attrsPast)
	if results["177"].Status != AttrStatusWarning || overall != SMARTThresholdStatusWarning {
		t.Fatalf("when_failed=past should warn, got %+v overall=%d", results["177"], overall)
	}
}

func TestAtaCommandTimeoutTransformMultiSpace(t *testing.T) {
	attrs := map[int]*AtaAttrInput{
		188: {Value: 100, RawValue: 4295032833, RawString: "1  1  1"},
	}
	PrepareAtaTransformedValues(attrs)
	if attrs[188].TransformedValue != 1 {
		t.Fatalf("TransformedValue = %d, want 1", attrs[188].TransformedValue)
	}
}

func TestGenerateThresholdSummaryIsDeterministic(t *testing.T) {
	statuses := map[string]SmartAttrThresholdResult{
		"197": {AttributeID: "197", Status: AttrStatusFailed},
		"5":   {AttributeID: "5", Status: AttrStatusFailed},
		"199": {AttributeID: "199", Status: AttrStatusWarning},
		"3":   {AttributeID: "3", Status: AttrStatusWarning},
	}
	got := GenerateThresholdSummary(statuses)
	want := "Failed: 197, 5; Warning: 199, 3"
	if got != want {
		t.Fatalf("GenerateThresholdSummary() = %q, want %q", got, want)
	}
}

func TestScsiThresholds(t *testing.T) {
	_, overall := ComputeScsiAttributeStatuses(&ScsiAttrInput{GrownDefectList: 2})
	if overall != SMARTThresholdStatusFailed {
		t.Fatalf("expected SCSI grown defects > 0 to fail, got %d", overall)
	}
}

func TestAtaNormalizedAboveMaxHighPasses(t *testing.T) {
	// WD drives report normalized values on a 200-scale (healthy = 200 > maxHigh 100).
	attrs := map[int]*AtaAttrInput{
		184: {Value: 200, RawValue: 0, RawString: "0"},
	}
	results, overall := ComputeAtaAttributeStatuses(attrs)
	if results["184"].Status != AttrStatusPassed || overall != SMARTThresholdStatusPassed {
		t.Fatalf("expected attr 184 normalized=200 to pass, got status=%q overall=%d", results["184"].Status, overall)
	}
}

func TestAtaCommandTimeoutTransformInt64(t *testing.T) {
	attrs := map[int]*AtaAttrInput{
		188: {Value: 100, RawValue: 5000000000, RawString: "5000000000 0 0"},
	}
	PrepareAtaTransformedValues(attrs)
	if attrs[188].TransformedValue != 5000000000 {
		t.Fatalf("TransformedValue = %d, want 5000000000", attrs[188].TransformedValue)
	}
}
