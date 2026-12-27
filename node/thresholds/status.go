package thresholds

import (
	"sort"
	"strconv"
	"strings"
)

const (
	SMARTThresholdStatusPassed  = 0
	SMARTThresholdStatusWarning = 1
	SMARTThresholdStatusFailed  = 2
)

const (
	AttrStatusPassed  = "passed"
	AttrStatusWarning = "warning"
	AttrStatusFailed  = "failed"
)

type SmartAttrThresholdResult struct {
	AttributeID  string  `json:"attribute_id"`
	Status       string  `json:"status"`
	StatusReason string  `json:"status_reason,omitempty"`
	FailureRate  float64 `json:"failure_rate,omitempty"`
}

func ComputeAtaAttributeStatuses(attrs map[int]*AtaAttrInput) (map[string]SmartAttrThresholdResult, int) {
	results := make(map[string]SmartAttrThresholdResult)
	overallStatus := SMARTThresholdStatusPassed

	for id, attr := range attrs {
		result := computeSingleAtaStatus(id, attr)
		results[strconv.Itoa(id)] = result

		switch result.Status {
		case AttrStatusFailed:
			overallStatus = SMARTThresholdStatusFailed
		case AttrStatusWarning:
			if overallStatus == SMARTThresholdStatusPassed {
				overallStatus = SMARTThresholdStatusWarning
			}
		}
	}

	return results, overallStatus
}

func computeSingleAtaStatus(id int, attr *AtaAttrInput) SmartAttrThresholdResult {
	result := SmartAttrThresholdResult{
		AttributeID: strconv.Itoa(id),
		Status:      AttrStatusPassed,
	}

	whenFailed := strings.ToUpper(strings.TrimSpace(attr.WhenFailed))
	if whenFailed == "NOW" || whenFailed == "FAILING_NOW" {
		result.Status = AttrStatusFailed
		result.StatusReason = "Attribute is failing manufacturer SMART threshold"
		return result
	}

	if whenFailed == "PAST" || whenFailed == "IN_THE_PAST" {
		result.Status = AttrStatusWarning
		result.StatusReason = "Attribute has previously failed manufacturer SMART threshold"
	}

	smartMetadata, ok := AtaMetadata[id]
	if !ok || len(smartMetadata.ObservedThresholds) == 0 {
		return result
	}

	var value int64
	switch smartMetadata.DisplayType {
	case AtaSmartAttributeDisplayTypeNormalized:
		value = int64(attr.Value)
	case AtaSmartAttributeDisplayTypeTransformed:
		value = attr.TransformedValue
	default:
		value = attr.RawValue
	}

	minLow := smartMetadata.ObservedThresholds[0].Low
	lowAFR := smartMetadata.ObservedThresholds[0].AnnualFailureRate
	maxHigh := smartMetadata.ObservedThresholds[0].High
	highAFR := smartMetadata.ObservedThresholds[0].AnnualFailureRate

	for _, obsThresh := range smartMetadata.ObservedThresholds {
		if obsThresh.Low < minLow {
			minLow = obsThresh.Low
			lowAFR = obsThresh.AnnualFailureRate
		}
		if obsThresh.High > maxHigh {
			maxHigh = obsThresh.High
			highAFR = obsThresh.AnnualFailureRate
		}
		if obsThresh.Low <= value && value <= obsThresh.High {
			result.FailureRate = obsThresh.AnnualFailureRate

			if smartMetadata.Critical {
				if obsThresh.AnnualFailureRate >= 0.10 {
					result.Status = AttrStatusFailed
					result.StatusReason = "Observed Failure Rate for Critical Attribute is greater than 10%"
				}
			} else {
				if obsThresh.AnnualFailureRate >= 0.20 {
					result.Status = AttrStatusFailed
					result.StatusReason = "Observed Failure Rate for Non-Critical Attribute is greater than 20%"
				} else if obsThresh.AnnualFailureRate >= 0.10 {
					if result.Status != AttrStatusFailed {
						result.Status = AttrStatusWarning
					}
					result.StatusReason = "Observed Failure Rate for Non-Critical Attribute is greater than 10%"
				}
			}
			return result
		}
	}

	if smartMetadata.Critical {
		// Values beyond the worst observed failure bucket are strictly worse
		// than the highest observed failure rate, not merely a warning.
		worseThanObserved := false
		if smartMetadata.DisplayType == AtaSmartAttributeDisplayTypeNormalized {
			// Normalized values above maxHigh (e.g. WD's 200/253-based healthy
			// scale) are strictly healthier than 100 and must not warn.
			if value > maxHigh {
				return result
			}
			worseThanObserved = value < minLow && lowAFR >= 0.10
		} else if smartMetadata.Ideal == ObservedThresholdIdealLow {
			worseThanObserved = value > maxHigh && highAFR >= 0.10
		} else if smartMetadata.Ideal == ObservedThresholdIdealHigh {
			worseThanObserved = value < minLow && lowAFR >= 0.10
		}
		if worseThanObserved {
			result.Status = AttrStatusFailed
			result.StatusReason = "Critical Attribute exceeds observed failure thresholds"
			return result
		}
		if result.Status == AttrStatusPassed {
			result.Status = AttrStatusWarning
		}
		result.StatusReason = "Could not determine Observed Failure Rate for Critical Attribute"
	}

	return result
}

type AtaAttrInput struct {
	Value            int
	RawValue         int64
	RawString        string
	WhenFailed       string
	TransformedValue int64
}

func PrepareAtaTransformedValues(attrs map[int]*AtaAttrInput) {
	for id, attr := range attrs {
		smartMetadata, ok := AtaMetadata[id]
		if !ok || smartMetadata.Transform == nil {
			continue
		}
		attr.TransformedValue = smartMetadata.Transform(int64(attr.Value), attr.RawValue, attr.RawString)
	}
}

var (
	nvmeMetaLookup = buildSimpleLookup(NvmeMetadata)
	scsiMetaLookup = buildSimpleLookup(ScsiMetadata)
)

func buildSimpleLookup(src map[string]SimpleAttributeMetadata) metadataLookup {
	meta := make(metadataLookup, len(src))
	for k, v := range src {
		meta[k] = attrMeta{Ideal: v.Ideal, Critical: v.Critical}
	}
	return meta
}

func ComputeNvmeAttributeStatuses(health *NvmeHealthInput) (map[string]SmartAttrThresholdResult, int) {
	attrs := []attrInput{
		{"critical_warning", int64(health.CriticalWarning), 0},
		{"available_spare", int64(health.AvailableSpare), int64(health.AvailableSpareThreshold)},
		{"percentage_used", int64(health.PercentageUsed), 100},
		{"media_errors", health.MediaErrors, 0},
		{"num_err_log_entries", health.NumErrLogEntries, -1},
	}

	results, overallStatus := computeAttrResults(attrs, nvmeMetaLookup)

	// Temperature has no fixed numeric threshold in NvmeMetadata; use the
	// drive-reported warning/critical composite thresholds instead.
	if health.CriticalCompTempThreshold > 0 &&
		health.Temperature >= health.CriticalCompTempThreshold {
		results["temperature"] = SmartAttrThresholdResult{
			AttributeID:  "temperature",
			Status:       AttrStatusFailed,
			StatusReason: "Temperature reached the critical threshold",
		}
		overallStatus = SMARTThresholdStatusFailed
	} else if health.WarnCompTempThreshold > 0 &&
		health.Temperature >= health.WarnCompTempThreshold {
		results["temperature"] = SmartAttrThresholdResult{
			AttributeID:  "temperature",
			Status:       AttrStatusWarning,
			StatusReason: "Temperature reached the warning threshold",
		}
		if overallStatus == SMARTThresholdStatusPassed {
			overallStatus = SMARTThresholdStatusWarning
		}
	} else {
		results["temperature"] = SmartAttrThresholdResult{
			AttributeID: "temperature",
			Status:      AttrStatusPassed,
		}
	}

	return results, overallStatus
}

type NvmeHealthInput struct {
	CriticalWarning           int
	Temperature               int
	WarnCompTempThreshold     int
	CriticalCompTempThreshold int
	AvailableSpare            int
	AvailableSpareThreshold   int
	PercentageUsed            int
	MediaErrors               int64
	NumErrLogEntries          int64
}

func ComputeScsiAttributeStatuses(scsiInput *ScsiAttrInput) (map[string]SmartAttrThresholdResult, int) {
	attrs := []attrInput{
		{"scsi_grown_defect_list", scsiInput.GrownDefectList, 0},
		{"read_errors_corrected_by_rereads_rewrites", scsiInput.ReadErrorsCorrectedByRereads, 0},
		{"read_total_uncorrected_errors", scsiInput.ReadTotalUncorrectedErrors, 0},
		{"write_errors_corrected_by_rereads_rewrites", scsiInput.WriteErrorsCorrectedByRereads, 0},
		{"write_total_uncorrected_errors", scsiInput.WriteTotalUncorrectedErrors, 0},
	}

	return computeAttrResults(attrs, scsiMetaLookup)
}

type attrInput struct {
	id        string
	value     int64
	threshold int64
}

type attrMeta struct {
	Ideal    string
	Critical bool
}

type metadataLookup map[string]attrMeta

func computeAttrResults(attrs []attrInput, meta metadataLookup) (map[string]SmartAttrThresholdResult, int) {
	results := make(map[string]SmartAttrThresholdResult)
	overallStatus := SMARTThresholdStatusPassed

	for _, attr := range attrs {
		if attr.threshold == -1 {
			results[attr.id] = SmartAttrThresholdResult{
				AttributeID: attr.id,
				Status:      AttrStatusPassed,
			}
			continue
		}

		info, ok := meta[attr.id]
		if !ok {
			results[attr.id] = SmartAttrThresholdResult{
				AttributeID: attr.id,
				Status:      AttrStatusPassed,
			}
			continue
		}

		failed := false
		if (info.Ideal == "low" && attr.value > attr.threshold) ||
			(info.Ideal == "high" && attr.value < attr.threshold) {
			failed = true
		}

		status := AttrStatusPassed
		reason := ""
		if failed {
			status = AttrStatusFailed
			reason = "Attribute is failing recommended SMART threshold"
		}

		results[attr.id] = SmartAttrThresholdResult{
			AttributeID:  attr.id,
			Status:       status,
			StatusReason: reason,
		}

		if failed {
			if info.Critical {
				overallStatus = SMARTThresholdStatusFailed
			} else if overallStatus == SMARTThresholdStatusPassed {
				overallStatus = SMARTThresholdStatusWarning
			}
		}
	}

	return results, overallStatus
}

type ScsiAttrInput struct {
	GrownDefectList               int64
	ReadErrorsCorrectedByRereads  int64
	ReadTotalUncorrectedErrors    int64
	WriteErrorsCorrectedByRereads int64
	WriteTotalUncorrectedErrors   int64
}

func GenerateThresholdSummary(attrStatuses map[string]SmartAttrThresholdResult) string {
	if len(attrStatuses) == 0 {
		return ""
	}

	var failedAttrs, warningAttrs []string
	for id, result := range attrStatuses {
		if result.Status == AttrStatusFailed {
			failedAttrs = append(failedAttrs, id)
		} else if result.Status == AttrStatusWarning {
			warningAttrs = append(warningAttrs, id)
		}
	}
	sort.Strings(failedAttrs)
	sort.Strings(warningAttrs)

	var parts []string
	if len(failedAttrs) > 0 {
		parts = append(parts, "Failed: "+strings.Join(failedAttrs, ", "))
	}
	if len(warningAttrs) > 0 {
		parts = append(parts, "Warning: "+strings.Join(warningAttrs, ", "))
	}
	return strings.Join(parts, "; ")
}
