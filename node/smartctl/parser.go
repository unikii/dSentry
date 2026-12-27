package smartctl

import (
	"crypto/md5"
	"encoding/json"
	"fmt"
	"math"
	"regexp"
	"strconv"
	"strings"

	"github.com/unikii/dsentry/node/thresholds"
)

const (
	maxIntVal = int64(^uint(0) >> 1)
)

func clampInt64ToInt(v int64) int {
	if v > maxIntVal {
		return int(maxIntVal)
	}
	if v < -maxIntVal-1 {
		return int(-maxIntVal - 1)
	}
	return int(v)
}

func clampUint64ToInt64(v uint64) int64 {
	if v > math.MaxInt64 {
		return math.MaxInt64
	}
	return int64(v)
}

func clampUint64ToInt(v uint64) int {
	return clampInt64ToInt(clampUint64ToInt64(v))
}

func safeMulInt64(a, b int64) (int64, bool) {
	if a < 0 || b < 0 {
		return 0, false
	}
	if a == 0 || b == 0 {
		return 0, true
	}
	if a > math.MaxInt64/b {
		return math.MaxInt64, true
	}
	return a * b, true
}

func safeMulUint64ToInt64(a uint64, b int64) int64 {
	if b <= 0 || a == 0 {
		return 0
	}
	ub := uint64(b)
	if a > uint64(math.MaxInt64)/ub {
		return math.MaxInt64
	}
	return int64(a * ub)
}

// ============================================
// 1. RAW JSON STRUCTURES (smartctl -a -j output)
// ============================================

type SmartctlOutput struct {
	Device           DeviceInfo       `json:"device"`
	ModelFamily      string           `json:"model_family,omitempty"`
	ModelName        string           `json:"model_name"`
	SerialNumber     string           `json:"serial_number"`
	WWN              *WWNInfo         `json:"wwn,omitempty"`
	LogicalUnitID    string           `json:"logical_unit_id,omitempty"`
	FirmwareVersion  string           `json:"firmware_version"`
	UserCapacity     *UserCapacity    `json:"user_capacity,omitempty"`
	LogicalBlockSize int64            `json:"logical_block_size,omitempty"`
	SMARTSupport     *SMARTSupport    `json:"smart_support,omitempty"`
	SMARTStatus      *SMARTStatus     `json:"smart_status,omitempty"`
	Temperature      *TemperatureInfo `json:"temperature,omitempty"`
	PowerOnTime      *PowerOnTimeInfo `json:"power_on_time,omitempty"`
	PowerCycleCount  *int             `json:"power_cycle_count,omitempty"`

	FormFactor   *FormFactorInfo `json:"form_factor,omitempty"`
	RotationRate *int            `json:"rotation_rate,omitempty"`

	ATASMARTAttributes *ATASMARTAttributes `json:"ata_smart_attributes,omitempty"`

	SCSIGrownDefectList      *int                      `json:"scsi_grown_defect_list,omitempty"`
	SCSIErrorCounters        *SCSIErrorCounters        `json:"scsi_error_counter_log,omitempty"`
	SCSIStartStop            *SCSIStartStop            `json:"scsi_start_stop_cycle_counter,omitempty"`
	SCSITemperature          *SCSITemperature          `json:"scsi_temperature,omitempty"`
	SCSIProtocolPort         *SCSIProtocolPort         `json:"scsi_protocol_specific_port,omitempty"`
	SCSISASPort0             *SCSISASPort              `json:"scsi_sas_port_0,omitempty"`
	SCSISASPort1             *SCSISASPort              `json:"scsi_sas_port_1,omitempty"`
	SCSIVendor               string                    `json:"scsi_vendor,omitempty"`
	SCSIProduct              string                    `json:"scsi_product,omitempty"`
	SCSIRevision             string                    `json:"scsi_revision,omitempty"`
	SCSIModelName            string                    `json:"scsi_model_name,omitempty"`
	SCSISerialNumber         string                    `json:"scsi_serial_number,omitempty"`
	Vendor                   string                    `json:"vendor,omitempty"`
	Revision                 string                    `json:"revision,omitempty"`
	SCSIEnvironmentalReports *SCSIEnvironmentalReports `json:"scsi_environmental_reports,omitempty"`

	NVMESMARTHealth          *NVMESMARTHealth            `json:"nvme_smart_health_information_log,omitempty"`
	NVMeTotalCapacity        *int64                      `json:"nvme_total_capacity,omitempty"`
	NVMeNamespaces           []NVMeNamespace             `json:"nvme_namespaces,omitempty"`
	NVMeMaxDataTransferPages *int                        `json:"nvme_maximum_data_transfer_pages,omitempty"`
	NVMeCompositeTempThresh  *NVMeCompositeTempThreshold `json:"nvme_composite_temperature_threshold,omitempty"`
	NVMePCIVendor            *NVMePCIVendorInfo          `json:"nvme_pci_vendor,omitempty"`
	NVMeIEEEOUIIdentifier    *int                        `json:"nvme_ieee_oui_identifier,omitempty"`

	NonMediumErrorCount  *int64 `json:"non_medium_error_count,omitempty"`
	SCSIPctUsedEndurance *int   `json:"scsi_percentage_used_endurance_indicator,omitempty"`
}

type NVMeCompositeTempThreshold struct {
	Warning  int `json:"warning"`
	Critical int `json:"critical"`
}

type NVMePCIVendorInfo struct {
	ID          int `json:"id"`
	SubsystemID int `json:"subsystem_id"`
}

type NVMeNamespace struct {
	Size UserCapacity `json:"size"`
}

func (o *SmartctlOutput) Normalize() {
	if o.ModelName == "" && o.SCSIModelName != "" {
		o.ModelName = o.SCSIModelName
	}
	if o.SerialNumber == "" && o.SCSISerialNumber != "" {
		o.SerialNumber = o.SCSISerialNumber
	}
	if o.SCSIVendor == "" && o.Vendor != "" {
		o.SCSIVendor = o.Vendor
	}
	if o.FirmwareVersion == "" {
		if o.SCSIRevision != "" {
			o.FirmwareVersion = o.SCSIRevision
		} else if o.Revision != "" {
			o.FirmwareVersion = o.Revision
		}
	}
	if o.UserCapacity == nil || o.UserCapacity.Bytes == 0 {
		if o.NVMeTotalCapacity != nil && *o.NVMeTotalCapacity > 0 {
			o.UserCapacity = &UserCapacity{Bytes: *o.NVMeTotalCapacity}
		} else if len(o.NVMeNamespaces) > 0 && o.NVMeNamespaces[0].Size.Bytes > 0 {
			o.UserCapacity = &UserCapacity{Bytes: o.NVMeNamespaces[0].Size.Bytes}
		}
	}
}

type DeviceInfo struct {
	Name     string `json:"name"`
	Type     string `json:"type"`
	Protocol string `json:"protocol"`
}

type WWNInfo struct {
	Naa int    `json:"naa"`
	Oui int    `json:"oui"`
	ID  uint64 `json:"id"`
}

type UserCapacity struct {
	Blocks int64 `json:"blocks"`
	Bytes  int64 `json:"bytes"`
}

type SMARTSupport struct {
	Enabled   bool `json:"enabled"`
	Available bool `json:"available"`
}

type SMARTStatus struct {
	Passed bool `json:"passed"`
}

type TemperatureInfo struct {
	Current          int `json:"current"`
	DriveTrip        int `json:"drive_trip,omitempty"`
	OpLimitMax       int `json:"op_limit_max,omitempty"`
	CriticalLimitMax int `json:"critical_limit_max,omitempty"`
}

type PowerOnTimeInfo struct {
	Hours   int `json:"hours,omitempty"`
	Minutes int `json:"minutes,omitempty"`
}

type ATASMARTAttributes struct {
	Table []ATASMARTAttribute `json:"table"`
}

type ATASMARTAttribute struct {
	ID         int    `json:"id"`
	Name       string `json:"name"`
	Value      int    `json:"value"`
	Worst      int    `json:"worst"`
	Thresh     int    `json:"thresh"`
	WhenFailed string `json:"when_failed"`
	Raw        struct {
		Value  int64  `json:"value"`
		String string `json:"string"`
	} `json:"raw"`
}

type NVMESMARTHealth struct {
	CriticalWarning                       int    `json:"critical_warning"`
	Temperature                           int    `json:"temperature"`
	AvailableSpare                        int    `json:"available_spare"`
	AvailableSpareThreshold               int    `json:"available_spare_threshold"`
	PercentageUsed                        int    `json:"percentage_used"`
	DataUnitsRead                         uint64 `json:"data_units_read"`
	DataUnitsWritten                      uint64 `json:"data_units_written"`
	HostReadCommands                      uint64 `json:"host_reads"`
	HostWriteCommands                     uint64 `json:"host_writes"`
	ControllerBusyTime                    uint64 `json:"controller_busy_time"`
	PowerCycles                           uint64 `json:"power_cycles"`
	PowerOnHours                          uint64 `json:"power_on_hours"`
	UnsafeShutdowns                       uint64 `json:"unsafe_shutdowns"`
	MediaAndDataIntegrityErrors           uint64 `json:"media_errors"`
	ErrorInformationLogEntries            uint64 `json:"num_err_log_entries"`
	WarningCompTemperatureTime            int    `json:"warning_temp_time"`
	CriticalCompTemperatureTime           int    `json:"critical_comp_time"`
	TemperatureSensors                    []int  `json:"temperature_sensors,omitempty"`
	ThermalManagementTemp1TransitionCount int    `json:"thermal_management_temp1_transition_count,omitempty"`
	ThermalManagementTemp2TransitionCount int    `json:"thermal_management_temp2_transition_count,omitempty"`
	ThermalManagementTemp1TotalTime       int    `json:"thermal_management_temp1_total_time,omitempty"`
	ThermalManagementTemp2TotalTime       int    `json:"thermal_management_temp2_total_time,omitempty"`
}

type SCSIErrorCounters struct {
	Read  *SCSIErrorCountersEntry `json:"read,omitempty"`
	Write *SCSIErrorCountersEntry `json:"write,omitempty"`
}

type SCSIErrorCountersEntry struct {
	ErrorsCorrectedByRereadsRewrites *uint64        `json:"errors_corrected_by_rereads_rewrites,omitempty"`
	TotalUncorrectedErrors           *uint64        `json:"total_uncorrected_errors,omitempty"`
	GigabytesProcessed               *SCSIGigabytes `json:"gigabytes_processed,omitempty"`
}

type SCSIGigabytes struct {
	Value float64 `json:"value"`
	Units string  `json:"units"`
	Valid bool    `json:"-"`
}

func (g *SCSIGigabytes) Bytes() (int64, bool) {
	if g == nil {
		return 0, false
	}
	// Support both JSON-unmarshaled values (Valid=true) and direct struct
	// literals in tests ({Value: 100, Units: "GB"}), while ignoring unparseable
	// placeholders like "N/A" (Valid=false, Value=0, Units="").
	if !g.Valid && g.Value == 0 && g.Units == "" {
		return 0, false
	}
	if math.IsNaN(g.Value) || math.IsInf(g.Value, 0) || g.Value < 0 {
		return 0, false
	}
	var mult float64
	switch strings.ToUpper(strings.TrimSpace(g.Units)) {
	case "", "GB":
		mult = 1_000_000_000
	case "GIB":
		mult = 1024 * 1024 * 1024
	case "TB":
		mult = 1_000_000_000_000
	case "TIB":
		mult = 1024 * 1024 * 1024 * 1024
	case "MB":
		mult = 1_000_000
	case "MIB":
		mult = 1024 * 1024
	case "KB":
		mult = 1_000
	case "KIB":
		mult = 1024
	case "B", "BYTES":
		mult = 1
	default:
		mult = 1_000_000_000
	}
	bytesFloat := g.Value * mult
	if bytesFloat >= float64(math.MaxInt64) {
		return math.MaxInt64, true
	}
	return int64(bytesFloat), true
}

func (g *SCSIGigabytes) UnmarshalJSON(data []byte) error {
	if len(data) == 0 || string(data) == "null" {
		return nil
	}
	if data[0] == '{' {
		type alias SCSIGigabytes
		if err := json.Unmarshal(data, (*alias)(g)); err != nil {
			return err
		}
		g.Valid = true
		return nil
	}
	if data[0] == '"' {
		var s string
		if err := json.Unmarshal(data, &s); err != nil {
			return err
		}
		val, err := strconv.ParseFloat(strings.TrimSpace(s), 64)
		if err != nil {
			// Some drives report non-numeric placeholders like "N/A"; treat as unset
			// instead of failing the entire SMART JSON parse.
			g.Valid = false
			g.Value = 0
			g.Units = ""
			return nil
		}
		g.Value = val
		g.Units = "GB"
		g.Valid = true
		return nil
	}
	var val float64
	if err := json.Unmarshal(data, &val); err != nil {
		return err
	}
	g.Value = val
	g.Units = "GB"
	g.Valid = true
	return nil
}

type FormFactorInfo struct {
	Name string
}

func (f *FormFactorInfo) UnmarshalJSON(data []byte) error {
	if len(data) == 0 || string(data) == "null" {
		return nil
	}
	if data[0] == '{' {
		var obj struct {
			AtaValue  int    `json:"ata_value"`
			Name      string `json:"name"`
			ScsiValue int    `json:"scsi_value"`
			String    string `json:"string"`
		}
		if err := json.Unmarshal(data, &obj); err != nil {
			return err
		}
		if obj.Name != "" {
			f.Name = obj.Name
		} else {
			f.Name = obj.String
		}
		return nil
	}
	var s string
	if err := json.Unmarshal(data, &s); err != nil {
		return err
	}
	f.Name = s
	return nil
}

type SCSIStartStop struct {
	YearOfManufacture                          string `json:"year_of_manufacture,omitempty"`
	WeekOfManufacture                          string `json:"week_of_manufacture,omitempty"`
	SpecifiedCycleCountOverDeviceLifetime      *int   `json:"specified_cycle_count_over_device_lifetime,omitempty"`
	AccumulatedStartStopCycles                 *int   `json:"accumulated_start_stop_cycles,omitempty"`
	SpecifiedLoadUnloadCountOverDeviceLifetime *int   `json:"specified_load_unload_count_over_device_lifetime,omitempty"`
	AccumulatedLoadUnloadCycles                *int   `json:"accumulated_load_unload_cycles,omitempty"`
}

type SCSIEnvironmentalReports struct {
	Temperature1 SCSITemperatureReport `json:"temperature_1"`
}

type SCSITemperatureReport struct {
	Current     int `json:"current"`
	LifetimeMax int `json:"lifetime_maximum"`
}

type SCSITemperature struct {
	Current   int `json:"current"`
	DriveTrip int `json:"drive_trip,omitempty"`
	Reference int `json:"reference,omitempty"`
}

type SCSIProtocolPort struct {
	InvalidDwordCount          *uint64 `json:"invalid_dword_count,omitempty"`
	RunningDisparityErrorCount *uint64 `json:"running_disparity_error_count,omitempty"`
	LossOfDwordSyncCount       *uint64 `json:"loss_of_dword_synchronization_count,omitempty"`
	PhyResetProblemCount       *uint64 `json:"phy_reset_problem_count,omitempty"`
}

type SCSISASPhy struct {
	InvalidDwordCount          *uint64 `json:"invalid_dword_count,omitempty"`
	RunningDisparityErrorCount *uint64 `json:"running_disparity_error_count,omitempty"`
	LossOfDwordSyncCount       *uint64 `json:"loss_of_dword_synchronization_count,omitempty"`
	PhyResetProblemCount       *uint64 `json:"phy_reset_problem_count,omitempty"`
}

type SCSISASPort struct {
	Phy0 *SCSISASPhy `json:"phy_0,omitempty"`
}

// ============================================
// 2. UNIFIED METRICS STRUCT (what we store)
// ============================================

type DeviceMeta struct {
	DeviceHash                      string  `json:"-"`
	DeviceName                      string  `json:"device_name"`
	SerialNumber                    string  `json:"serial_number"`
	ModelName                       string  `json:"model_name"`
	Vendor                          string  `json:"vendor"`
	Protocol                        string  `json:"protocol"`
	SMARTStatus                     int     `json:"smart_status"`           // 0=PASSED, 1=FAILED, 2=UNKNOWN/N/A
	SMARTThresholdStatus            int     `json:"smart_threshold_status"` // 0=PASSED, 1=WARNING, 2=FAILED (based on observed thresholds)
	SMARTEnabled                    bool    `json:"smart_enabled"`          // true if SMART is enabled (device reports it)
	SMARTAvailable                  bool    `json:"smart_available"`        // true if SMART is supported by the device
	TotalCapacityBytes              int64   `json:"total_capacity_bytes"`
	FirmwareVersion                 string  `json:"firmware_version"`
	WWN                             string  `json:"wwn,omitempty"`
	ATAMinTemperatureCelsius        *int    `json:"ata_min_temperature_celsius,omitempty"`
	ATAMaxTemperatureCelsius        *int    `json:"ata_max_temperature_celsius,omitempty"`
	SSDTBWWarranty                  *int64  `json:"ssd_tbw_warranty,omitempty"`
	NVMEAvailableSpareThreshold     *int    `json:"nvme_available_spare_threshold,omitempty"`
	NVMEWarnCompTempThreshold       *int    `json:"nvme_warn_comp_temp_threshold,omitempty"`
	NVMECriticalCompTempThreshold   *int    `json:"nvme_critical_comp_temp_threshold,omitempty"`
	NVMEMaxDataTransferSize         *int    `json:"nvme_maximum_data_transfer_size,omitempty"`
	NVMePCIVendorID                 *string `json:"nvme_pci_vendor_id,omitempty"`
	NVMePCIVendorSubsystemID        *string `json:"nvme_pci_vendor_subsystem_id,omitempty"`
	NVMeIEEEOUIIdentifier           *string `json:"nvme_ieee_oui_identifier,omitempty"`
	HDDFormFactor                   *string `json:"hdd_form_factor,omitempty"`
	HDDRotationRate                 *int    `json:"hdd_rotation_rate,omitempty"`
	SCSIHDDSpecifiedCycleCount      *int    `json:"scsi_hdd_specified_cycle_count,omitempty"`
	SCSIHDDSpecifiedLoadUnloadCount *int    `json:"scsi_hdd_specified_load_unload_count,omitempty"`
	SCSIManufacturingDate           *string `json:"scsi_manufacturing_date,omitempty"`
	SCSIDriveTripTemperature        *int    `json:"scsi_drive_trip_temperature,omitempty"`
}

// DeviceMetrics is the wire format pushed to the hub. The JSON tags below
// ARE the contract with hub/api (schemas/metrics_schema.json references these
// exact names via its "go_field" entries). Any rename must bump
// MetricsSchemaVersion and update the schema on both sides in the same
// release.
type DeviceMetrics struct {
	DeviceHash   string `json:"DeviceHash,omitempty"`
	TimestampUTC string `json:"TimestampUTC,omitempty"`

	// Universal metrics
	PowerOnHours        *int     `json:"PowerOnHours,omitempty"`
	PowerCycles         *int     `json:"PowerCycles,omitempty"`
	TemperatureCelsius  *int     `json:"TemperatureCelsius,omitempty"`
	TotalBytesWritten   *int64   `json:"TotalBytesWritten,omitempty"`
	TotalBytesRead      *int64   `json:"TotalBytesRead,omitempty"`
	WearLevelPct        *float64 `json:"WearLevelPct,omitempty"`
	AvailableSparePct   *int     `json:"AvailableSparePct,omitempty"`
	TransportErrorCount *int64   `json:"TransportErrorCount,omitempty"`
	UnsafeShutdownCount *int     `json:"UnsafeShutdownCount,omitempty"`

	// NVMe specific
	NVMECriticalWarning             *int   `json:"NVMECriticalWarning,omitempty"`
	NVMEHostReadCommands            *int64 `json:"NVMEHostReadCommands,omitempty"`
	NVMEHostWriteCommands           *int64 `json:"NVMEHostWriteCommands,omitempty"`
	NVMEControllerBusyTime          *int64 `json:"NVMEControllerBusyTime,omitempty"`
	NVMEMediaAndDataIntegrityErrors *int   `json:"NVMEMediaAndDataIntegrityErrors,omitempty"`
	NVMEErrorLogEntries             *int64 `json:"NVMEErrorLogEntries,omitempty"`
	NVMEWarningCompTempTime         *int   `json:"NVMEWarningCompTempTime,omitempty"`
	NVMECriticalCompTempTime        *int   `json:"NVMECriticalCompTempTime,omitempty"`
	NVMEThermalT1TransitionCount    *int   `json:"NVMEThermalT1TransitionCount,omitempty"`
	NVMEThermalT2TransitionCount    *int   `json:"NVMEThermalT2TransitionCount,omitempty"`

	// ATA metrics
	ATARawReadErrorRate     *int64 `json:"ATARawReadErrorRate,omitempty"`
	ATAReallocatedSectorCt  *int   `json:"ATAReallocatedSectorCt,omitempty"`
	ATASeekErrorRate        *int64 `json:"ATASeekErrorRate,omitempty"`
	ATAReportedUncorrect    *int   `json:"ATAReportedUncorrect,omitempty"`
	ATACommandTimeout       *int   `json:"ATACommandTimeout,omitempty"`
	ATACurrentPendingSector *int   `json:"ATACurrentPendingSector,omitempty"`
	ATAOfflineUncorrectable *int   `json:"ATAOfflineUncorrectable,omitempty"`

	// HDD metrics
	HDDStartStopCount     *int `json:"HDDStartStopCount,omitempty"`
	HDDLoadUnloadCycles   *int `json:"HDDLoadUnloadCycles,omitempty"`
	ATAHDDSpinRetryCount  *int `json:"ATAHDDSpinRetryCount,omitempty"`
	ATAHDDGSenseErrorRate *int `json:"ATAHDDGSenseErrorRate,omitempty"`

	// SCSI specific
	SCSIElementsInGrownDefectList *int `json:"SCSIElementsInGrownDefectList,omitempty"`
}

// ============================================
// 3. PROTOCOL PARSER INTERFACE
// ============================================

type ProtocolParser interface {
	ParseMeta(output *SmartctlOutput) (*DeviceMeta, error)
	ParseMetrics(output *SmartctlOutput) (*DeviceMetrics, error)
}

// ============================================
// 4. PROTOCOL DETECTION
// ============================================

func DetectProtocol(output *SmartctlOutput) (string, error) {
	protocol := strings.ToLower(output.Device.Protocol)
	deviceType := strings.ToLower(output.Device.Type)

	switch {
	case strings.Contains(protocol, "nvme"):
		return "nvme", nil
	case strings.Contains(protocol, "scsi") || strings.Contains(protocol, "sas"):
		if output.RotationRate != nil {
			if *output.RotationRate > 0 {
				return "scsi_hdd", nil
			}
			return "scsi_ssd", nil
		}
		if output.SCSIPctUsedEndurance != nil && *output.SCSIPctUsedEndurance >= 0 {
			return "scsi_ssd", nil
		}
		if strings.Contains(deviceType, "ssd") {
			return "scsi_ssd", nil
		}
		return "scsi_hdd", nil
	case strings.Contains(protocol, "ata") || strings.Contains(protocol, "sata"):
		if output.RotationRate != nil {
			if *output.RotationRate > 0 {
				return "ata_hdd", nil
			}
			return "ata_ssd", nil
		}
		if output.ATASMARTAttributes != nil {
			for _, attr := range output.ATASMARTAttributes.Table {
				if attr.Name == "Rotation_Rate" {
					if attr.Raw.Value > 0 {
						return "ata_hdd", nil
					}
					return "ata_ssd", nil
				}
			}
		}
		if strings.Contains(deviceType, "ssd") || strings.Contains(strings.ToUpper(output.ModelName), "SSD") {
			return "ata_ssd", nil
		}
		return "ata_hdd", nil
	default:
		// Infer protocol from populated SMART sections when device.protocol is absent.
		if output.NVMESMARTHealth != nil {
			return "nvme", nil
		}
		if output.ATASMARTAttributes != nil {
			if output.RotationRate != nil && *output.RotationRate == 0 {
				return "ata_ssd", nil
			}
			if strings.Contains(strings.ToUpper(output.ModelName), "SSD") {
				return "ata_ssd", nil
			}
			return "ata_hdd", nil
		}
		if output.SCSIErrorCounters != nil || output.SCSIGrownDefectList != nil {
			if output.SCSIPctUsedEndurance != nil && *output.SCSIPctUsedEndurance >= 0 {
				return "scsi_ssd", nil
			}
			return "scsi_hdd", nil
		}
		return "", fmt.Errorf("unknown protocol: %s", protocol)
	}
}

func GetParser(protocol string) (ProtocolParser, error) {
	switch protocol {
	case "nvme":
		return &NVMEParser{}, nil
	case "ata_ssd":
		return &ATASSDParser{}, nil
	case "ata_hdd":
		return &ATAHDDParser{}, nil
	case "scsi_hdd":
		return &SCSIHDDParser{}, nil
	case "scsi_ssd":
		return &SCSISSDParser{}, nil
	default:
		return nil, fmt.Errorf("unsupported protocol: %s", protocol)
	}
}

// parseBaseMeta populates metadata fields common to all protocols.
func parseBaseMeta(output *SmartctlOutput, protocol, vendor string) *DeviceMeta {
	info := &DeviceMeta{
		SerialNumber:    output.SerialNumber,
		ModelName:       output.ModelName,
		Vendor:          vendor,
		Protocol:        protocol,
		FirmwareVersion: output.FirmwareVersion,
		DeviceHash:      ComputeDeviceHash(output, ""),
		SMARTStatus:     ComputeSmartStatus(output),
		SMARTEnabled:    output.SMARTSupport != nil && output.SMARTSupport.Enabled,
		SMARTAvailable:  output.SMARTSupport != nil && output.SMARTSupport.Available,
	}
	if output.UserCapacity != nil {
		info.TotalCapacityBytes = output.UserCapacity.Bytes
	}
	if output.WWN != nil {
		info.WWN = formatWWN(output.WWN)
	} else if output.LogicalUnitID != "" {
		info.WWN = output.LogicalUnitID
	}
	return info
}

// ============================================
// 5. NVME PARSER
// ============================================

type NVMEParser struct{}

func (p *NVMEParser) ParseMeta(output *SmartctlOutput) (*DeviceMeta, error) {
	info := parseBaseMeta(output, "nvme", "")

	health := output.NVMESMARTHealth
	if health != nil {
		spareThreshold := health.AvailableSpareThreshold
		info.NVMEAvailableSpareThreshold = &spareThreshold

		if health.PercentageUsed > 0 && health.DataUnitsWritten > 0 {
			totalWritten := float64(health.DataUnitsWritten) * 512000.0
			tbw := int64(totalWritten / (float64(health.PercentageUsed) / 100.0))
			info.SSDTBWWarranty = &tbw
		}
	}

	if output.NVMeMaxDataTransferPages != nil {
		// smartctl reports the NVMe MDTS in units of the minimum memory page
		// size (4 KiB); the hub/UI treat this field as bytes.
		size := *output.NVMeMaxDataTransferPages * 4096
		info.NVMEMaxDataTransferSize = &size
	}
	if output.NVMeCompositeTempThresh != nil {
		warn := output.NVMeCompositeTempThresh.Warning
		crit := output.NVMeCompositeTempThresh.Critical
		info.NVMEWarnCompTempThreshold = &warn
		info.NVMECriticalCompTempThreshold = &crit
	} else if output.Temperature != nil {
		if output.Temperature.OpLimitMax > 0 {
			warn := output.Temperature.OpLimitMax
			info.NVMEWarnCompTempThreshold = &warn
		}
		if output.Temperature.CriticalLimitMax > 0 {
			crit := output.Temperature.CriticalLimitMax
			info.NVMECriticalCompTempThreshold = &crit
		}
	}

	if output.NVMePCIVendor != nil {
		vendorID := fmt.Sprintf("0x%04X", output.NVMePCIVendor.ID)
		subsysID := fmt.Sprintf("0x%04X", output.NVMePCIVendor.SubsystemID)
		info.NVMePCIVendorID = &vendorID
		info.NVMePCIVendorSubsystemID = &subsysID
	}
	if output.NVMeIEEEOUIIdentifier != nil {
		oui := fmt.Sprintf("0x%06X", *output.NVMeIEEEOUIIdentifier)
		info.NVMeIEEEOUIIdentifier = &oui
	}

	return info, nil
}

func (p *NVMEParser) ParseMetrics(output *SmartctlOutput) (*DeviceMetrics, error) {
	health := output.NVMESMARTHealth
	if health == nil {
		return nil, fmt.Errorf("no NVMe health data found")
	}

	metrics := &DeviceMetrics{
		DeviceHash: ComputeDeviceHash(output, ""),
	}

	// Universal metrics
	powerOnHours := clampUint64ToInt(health.PowerOnHours)
	metrics.PowerOnHours = &powerOnHours

	powerCycles := clampUint64ToInt(health.PowerCycles)
	metrics.PowerCycles = &powerCycles

	if health.Temperature > 0 && health.Temperature <= 150 {
		temp := health.Temperature
		metrics.TemperatureCelsius = &temp
	}

	totalWritten := safeMulUint64ToInt64(health.DataUnitsWritten, 512000) // Convert to bytes
	metrics.TotalBytesWritten = &totalWritten

	totalRead := safeMulUint64ToInt64(health.DataUnitsRead, 512000)
	metrics.TotalBytesRead = &totalRead

	wearLevel := float64(health.PercentageUsed)
	metrics.WearLevelPct = &wearLevel

	availableSpare := health.AvailableSpare
	metrics.AvailableSparePct = &availableSpare

	unsafeShutdowns := clampUint64ToInt(health.UnsafeShutdowns)
	metrics.UnsafeShutdownCount = &unsafeShutdowns

	// NVMe specific
	criticalWarning := health.CriticalWarning
	metrics.NVMECriticalWarning = &criticalWarning

	hostReadCmds := clampUint64ToInt64(health.HostReadCommands)
	metrics.NVMEHostReadCommands = &hostReadCmds

	hostWriteCmds := clampUint64ToInt64(health.HostWriteCommands)
	metrics.NVMEHostWriteCommands = &hostWriteCmds

	busyTime := clampUint64ToInt64(health.ControllerBusyTime)
	metrics.NVMEControllerBusyTime = &busyTime

	mediaErrors := clampUint64ToInt(health.MediaAndDataIntegrityErrors)
	metrics.NVMEMediaAndDataIntegrityErrors = &mediaErrors

	errorLogEntries := clampUint64ToInt64(health.ErrorInformationLogEntries)
	metrics.NVMEErrorLogEntries = &errorLogEntries

	warningTempTime := health.WarningCompTemperatureTime
	metrics.NVMEWarningCompTempTime = &warningTempTime

	criticalTempTime := health.CriticalCompTemperatureTime
	metrics.NVMECriticalCompTempTime = &criticalTempTime

	t1Transition := health.ThermalManagementTemp1TransitionCount
	metrics.NVMEThermalT1TransitionCount = &t1Transition

	t2Transition := health.ThermalManagementTemp2TransitionCount
	metrics.NVMEThermalT2TransitionCount = &t2Transition

	return metrics, nil
}

// ============================================
// 6. SATA SSD PARSER
// ============================================

type ATASSDParser struct{}

func ataAttributes(output *SmartctlOutput) map[int]*ATASMARTAttribute {
	if output.ATASMARTAttributes == nil {
		return nil
	}
	return buildAttributeMap(output.ATASMARTAttributes.Table)
}

func (p *ATASSDParser) ParseMeta(output *SmartctlOutput) (*DeviceMeta, error) {
	info := parseBaseMeta(output, "ata_ssd", "")
	info.SSDTBWWarranty = estimateSSDTBWWarranty(output)
	extractATATempMinMax(ataAttributes(output), info)
	return info, nil
}

func extractTemperatureFromAttr(v *ATASMARTAttribute) int {
	rawStr := strings.TrimSpace(v.Raw.String)
	if fields := strings.Fields(rawStr); len(fields) > 0 {
		if parsed, err := strconv.Atoi(fields[0]); err == nil && parsed > 0 && parsed <= 150 {
			return parsed
		}
	}
	// ATA SMART temperature attributes pack current temperature in the lowest
	// byte (with min/max in higher bytes). Never return normalized v.Value,
	// which is inverted (100 - temp) on many vendors.
	if v.Raw.Value > 0 {
		if lowByte := int(v.Raw.Value & 0xFF); lowByte > 0 && lowByte <= 150 {
			return lowByte
		}
	}
	return 0
}

func (p *ATASSDParser) ParseMetrics(output *SmartctlOutput) (*DeviceMetrics, error) {
	if output.ATASMARTAttributes == nil {
		return nil, fmt.Errorf("no ATA SMART attributes found")
	}

	attrs := buildAttributeMap(output.ATASMARTAttributes.Table)
	metrics := &DeviceMetrics{
		DeviceHash: ComputeDeviceHash(output, ""),
	}

	parseUniversalATAMetrics(metrics, attrs, output)
	if wear, ok := extractATAWearPct(attrs); ok {
		metrics.WearLevelPct = &wear
	}
	if v := attrs[232]; v != nil && v.Value >= 0 && v.Value <= 100 {
		spare := v.Value
		metrics.AvailableSparePct = &spare
	}
	return metrics, nil
}

// ============================================
// 7. SATA HDD PARSER
// ============================================

type ATAHDDParser struct{}

func (p *ATAHDDParser) ParseMeta(output *SmartctlOutput) (*DeviceMeta, error) {
	info := parseBaseMeta(output, "ata_hdd", "")

	attrs := ataAttributes(output)
	if output.RotationRate != nil {
		info.HDDRotationRate = output.RotationRate
	} else if v := attrs[217]; v != nil && v.Name == "Rotation_Rate" {
		rotation := int(v.Raw.Value)
		info.HDDRotationRate = &rotation
	}
	if output.FormFactor != nil {
		ff := output.FormFactor.Name
		info.HDDFormFactor = &ff
	}

	extractATATempMinMax(attrs, info)

	return info, nil
}

func (p *ATAHDDParser) ParseMetrics(output *SmartctlOutput) (*DeviceMetrics, error) {
	if output.ATASMARTAttributes == nil {
		return nil, fmt.Errorf("no ATA SMART attributes found")
	}

	attrs := buildAttributeMap(output.ATASMARTAttributes.Table)
	metrics := &DeviceMetrics{
		DeviceHash: ComputeDeviceHash(output, ""),
	}

	// Same universal metrics parsing as SSD...
	parseUniversalATAMetrics(metrics, attrs, output)

	// HDD specific metrics
	if v := attrs[4]; v != nil {
		startStop := clampInt64ToInt(v.Raw.Value)
		metrics.HDDStartStopCount = &startStop
	}
	if v := attrs[193]; v != nil {
		loadUnload := clampInt64ToInt(v.Raw.Value)
		metrics.HDDLoadUnloadCycles = &loadUnload
	}
	if v := attrs[10]; v != nil {
		spinRetry := clampInt64ToInt(v.Raw.Value)
		metrics.ATAHDDSpinRetryCount = &spinRetry
	}
	if v := attrs[191]; v != nil {
		gSense := clampInt64ToInt(v.Raw.Value)
		metrics.ATAHDDGSenseErrorRate = &gSense
	}

	return metrics, nil
}

// ataTransferUnitBytes infers the byte multiplier of an ATA host-transfer
// attribute from its smartctl attribute name, falling back to LBA or MiB.
func ataTransferUnitBytes(attrName string, output *SmartctlOutput, defaultLBA bool) int64 {
	lower := strings.ToLower(attrName)
	switch {
	case strings.Contains(lower, "32mib"):
		return 32 * 1024 * 1024
	case strings.Contains(lower, "gib"):
		return 1024 * 1024 * 1024
	case strings.Contains(lower, "_gb") || strings.HasSuffix(lower, "gb"):
		return 1_000_000_000
	case strings.Contains(lower, "mib"):
		return 1024 * 1024
	case strings.Contains(lower, "_mb") || strings.HasSuffix(lower, "mb"):
		return 1_000_000
	case strings.Contains(lower, "lba"):
		return ataBytesPerLBA(output)
	case defaultLBA:
		return ataBytesPerLBA(output)
	default:
		return 1024 * 1024
	}
}

func extractATABytesWritten(attrs map[int]*ATASMARTAttribute, output *SmartctlOutput) (int64, bool) {
	if v := attrs[241]; v != nil {
		return safeMulInt64(v.Raw.Value, ataTransferUnitBytes(v.Name, output, true))
	}
	if v := attrs[175]; v != nil && isHostWriteCounter(v) {
		return safeMulInt64(v.Raw.Value, ataTransferUnitBytes(v.Name, output, false))
	}
	return 0, false
}

func extractATAWearPct(attrs map[int]*ATASMARTAttribute) (float64, bool) {
	for _, id := range []int{177, 233, 173, 231} {
		// Include Value == 0 (100% worn) so end-of-life SSDs still report wear.
		if v := attrs[id]; v != nil && v.Value >= 0 && v.Value <= 100 {
			return 100.0 - float64(v.Value), true
		}
	}
	return 0, false
}

func parseUniversalATAMetrics(metrics *DeviceMetrics, attrs map[int]*ATASMARTAttribute, output *SmartctlOutput) {
	if output.PowerOnTime != nil && (output.PowerOnTime.Hours > 0 || attrs[9] == nil || attrs[9].Raw.Value == 0) {
		hours := output.PowerOnTime.Hours
		metrics.PowerOnHours = &hours
	} else if v := attrs[9]; v != nil {
		hours := clampInt64ToInt(v.Raw.Value)
		metrics.PowerOnHours = &hours
	}

	if output.PowerCycleCount != nil {
		cycles := *output.PowerCycleCount
		metrics.PowerCycles = &cycles
	} else if v := attrs[12]; v != nil {
		cycles := clampInt64ToInt(v.Raw.Value)
		metrics.PowerCycles = &cycles
	}

	// Prefer smartctl's normalized top-level temperature, falling back to
	// attributes 194 and 190 in order.
	if output.Temperature != nil && output.Temperature.Current > 0 && output.Temperature.Current <= 150 {
		temp := output.Temperature.Current
		metrics.TemperatureCelsius = &temp
	}
	if metrics.TemperatureCelsius == nil {
		for _, id := range []int{194, 190} {
			if v := attrs[id]; v != nil {
				if temp := extractTemperatureFromAttr(v); temp > 0 {
					metrics.TemperatureCelsius = &temp
					break
				}
			}
		}
	}

	if written, ok := extractATABytesWritten(attrs, output); ok {
		metrics.TotalBytesWritten = &written
	}

	if v := attrs[242]; v != nil {
		if read, ok := safeMulInt64(v.Raw.Value, ataTransferUnitBytes(v.Name, output, true)); ok {
			metrics.TotalBytesRead = &read
		}
	} else if v := attrs[174]; v != nil && isHostReadCounter(v) {
		if read, ok := safeMulInt64(v.Raw.Value, ataTransferUnitBytes(v.Name, output, false)); ok {
			metrics.TotalBytesRead = &read
		}
	}

	if v := attrs[199]; v != nil {
		errors := v.Raw.Value
		metrics.TransportErrorCount = &errors
	}

	if v := attrs[192]; v != nil {
		shutdowns := clampInt64ToInt(v.Raw.Value)
		metrics.UnsafeShutdownCount = &shutdowns
	} else if v := attrs[174]; v != nil && (v.Name == "Power-Off_Retract_Count" || v.Name == "Unexpected_Power_Loss" || v.Name == "Unexpect_Power_Loss_Ct") {
		shutdowns := clampInt64ToInt(v.Raw.Value)
		metrics.UnsafeShutdownCount = &shutdowns
	}

	if v := attrs[1]; v != nil {
		metrics.ATARawReadErrorRate = &v.Raw.Value
	}
	if v := attrs[5]; v != nil {
		realloc := clampInt64ToInt(v.Raw.Value)
		metrics.ATAReallocatedSectorCt = &realloc
	}
	if v := attrs[7]; v != nil {
		metrics.ATASeekErrorRate = &v.Raw.Value
	}
	if v := attrs[187]; v != nil {
		uncorrect := clampInt64ToInt(v.Raw.Value)
		metrics.ATAReportedUncorrect = &uncorrect
	}
	if v := attrs[188]; v != nil {
		rawVal := v.Raw.Value
		if meta, ok := thresholds.AtaMetadata[188]; ok && meta.Transform != nil {
			rawVal = meta.Transform(int64(v.Value), v.Raw.Value, v.Raw.String)
		}
		timeout := clampInt64ToInt(rawVal)
		metrics.ATACommandTimeout = &timeout
	}
	if v := attrs[197]; v != nil {
		pending := clampInt64ToInt(v.Raw.Value)
		metrics.ATACurrentPendingSector = &pending
	}
	if v := attrs[198]; v != nil {
		offline := clampInt64ToInt(v.Raw.Value)
		metrics.ATAOfflineUncorrectable = &offline
	}
}

// ============================================
// 8. SCSI PARSERS (HDD & SSD)
// ============================================

func parseSCSIBaseStaticInfo(output *SmartctlOutput, protocol string) *DeviceMeta {
	info := parseBaseMeta(output, protocol, output.SCSIVendor)

	if output.SCSIStartStop != nil {
		if output.SCSIStartStop.YearOfManufacture != "" && output.SCSIStartStop.WeekOfManufacture != "" {
			dateStr := output.SCSIStartStop.YearOfManufacture + "-W" + output.SCSIStartStop.WeekOfManufacture
			info.SCSIManufacturingDate = &dateStr
		}
	}

	if output.SCSITemperature != nil && output.SCSITemperature.DriveTrip > 0 {
		tripTemp := output.SCSITemperature.DriveTrip
		info.SCSIDriveTripTemperature = &tripTemp
	} else if output.Temperature != nil && output.Temperature.DriveTrip > 0 {
		tripTemp := output.Temperature.DriveTrip
		info.SCSIDriveTripTemperature = &tripTemp
	}

	return info
}

func parseSCSIMetrics(metrics *DeviceMetrics, output *SmartctlOutput) {
	if output.PowerOnTime != nil {
		if output.PowerOnTime.Hours > 0 {
			metrics.PowerOnHours = &output.PowerOnTime.Hours
		} else if output.PowerOnTime.Minutes > 0 {
			hours := output.PowerOnTime.Minutes / 60
			if hours == 0 {
				hours = 1
			}
			metrics.PowerOnHours = &hours
		}
	}

	if output.SCSIStartStop != nil && output.SCSIStartStop.AccumulatedStartStopCycles != nil {
		metrics.PowerCycles = output.SCSIStartStop.AccumulatedStartStopCycles
	}

	if output.SCSIEnvironmentalReports != nil && output.SCSIEnvironmentalReports.Temperature1.Current > 0 && output.SCSIEnvironmentalReports.Temperature1.Current <= 150 {
		temp := output.SCSIEnvironmentalReports.Temperature1.Current
		metrics.TemperatureCelsius = &temp
	} else if output.SCSITemperature != nil && output.SCSITemperature.Current > 0 && output.SCSITemperature.Current <= 150 {
		temp := output.SCSITemperature.Current
		metrics.TemperatureCelsius = &temp
	} else if output.Temperature != nil && output.Temperature.Current > 0 && output.Temperature.Current <= 150 {
		temp := output.Temperature.Current
		metrics.TemperatureCelsius = &temp
	}

	if output.SCSIErrorCounters != nil {
		if output.SCSIErrorCounters.Read != nil {
			if readBytes, ok := output.SCSIErrorCounters.Read.GigabytesProcessed.Bytes(); ok {
				metrics.TotalBytesRead = &readBytes
			}
		}
		if output.SCSIErrorCounters.Write != nil {
			if writeBytes, ok := output.SCSIErrorCounters.Write.GigabytesProcessed.Bytes(); ok {
				metrics.TotalBytesWritten = &writeBytes
			}
		}
	}

	if output.NonMediumErrorCount != nil {
		transportErrors := *output.NonMediumErrorCount
		metrics.TransportErrorCount = &transportErrors
	}

	if output.SCSIProtocolPort != nil {
		addTransportErrors(metrics, output.SCSIProtocolPort.InvalidDwordCount)
		addTransportErrors(metrics, output.SCSIProtocolPort.RunningDisparityErrorCount)
		addTransportErrors(metrics, output.SCSIProtocolPort.LossOfDwordSyncCount)
		addTransportErrors(metrics, output.SCSIProtocolPort.PhyResetProblemCount)
	}
	for _, port := range []*SCSISASPort{output.SCSISASPort0, output.SCSISASPort1} {
		if port == nil || port.Phy0 == nil {
			continue
		}
		addTransportErrors(metrics, port.Phy0.InvalidDwordCount)
		addTransportErrors(metrics, port.Phy0.RunningDisparityErrorCount)
		addTransportErrors(metrics, port.Phy0.LossOfDwordSyncCount)
		addTransportErrors(metrics, port.Phy0.PhyResetProblemCount)
	}
}

func addTransportErrors(metrics *DeviceMetrics, count *uint64) {
	if count == nil {
		return
	}
	if metrics.TransportErrorCount == nil {
		zero := int64(0)
		metrics.TransportErrorCount = &zero
	}
	delta := clampUint64ToInt64(*count)
	if *metrics.TransportErrorCount > math.MaxInt64-delta {
		*metrics.TransportErrorCount = math.MaxInt64
		return
	}
	*metrics.TransportErrorCount += delta
}

type SCSIHDDParser struct{}

func (p *SCSIHDDParser) ParseMeta(output *SmartctlOutput) (*DeviceMeta, error) {
	info := parseSCSIBaseStaticInfo(output, "scsi_hdd")

	if output.SCSIStartStop != nil {
		info.SCSIHDDSpecifiedCycleCount = output.SCSIStartStop.SpecifiedCycleCountOverDeviceLifetime
		info.SCSIHDDSpecifiedLoadUnloadCount = output.SCSIStartStop.SpecifiedLoadUnloadCountOverDeviceLifetime
	}

	if output.FormFactor != nil {
		ff := output.FormFactor.Name
		info.HDDFormFactor = &ff
	}
	if output.RotationRate != nil {
		info.HDDRotationRate = output.RotationRate
	}

	return info, nil
}

func (p *SCSIHDDParser) ParseMetrics(output *SmartctlOutput) (*DeviceMetrics, error) {
	metrics := &DeviceMetrics{
		DeviceHash: ComputeDeviceHash(output, ""),
	}

	parseSCSIMetrics(metrics, output)

	if output.SCSIStartStop != nil {
		if output.SCSIStartStop.AccumulatedLoadUnloadCycles != nil {
			metrics.HDDLoadUnloadCycles = output.SCSIStartStop.AccumulatedLoadUnloadCycles
		}
	}

	if output.SCSIGrownDefectList != nil {
		metrics.SCSIElementsInGrownDefectList = output.SCSIGrownDefectList
	}

	return metrics, nil
}

type SCSISSDParser struct{}

func (p *SCSISSDParser) ParseMeta(output *SmartctlOutput) (*DeviceMeta, error) {
	info := parseSCSIBaseStaticInfo(output, "scsi_ssd")
	// Estimate the rated TBW from the endurance indicator and the bytes the
	// drive reports having written (same approach as the ATA/NVMe parsers).
	info.SSDTBWWarranty = estimateSCSISSDBW(output)
	return info, nil
}

// estimateSCSISSDBW estimates the drive's rated total bytes written from the
// used-endurance percentage and the cumulative host writes reported by the
// SCSI error counters. It returns nil when either signal is unavailable.
func estimateSCSISSDBW(output *SmartctlOutput) *int64 {
	if output.SCSIPctUsedEndurance == nil {
		return nil
	}
	wearPct := float64(*output.SCSIPctUsedEndurance)
	if wearPct <= 0 || wearPct > 100 {
		return nil
	}
	if output.SCSIErrorCounters == nil || output.SCSIErrorCounters.Write == nil ||
		output.SCSIErrorCounters.Write.GigabytesProcessed == nil {
		return nil
	}
	totalWritten, ok := output.SCSIErrorCounters.Write.GigabytesProcessed.Bytes()
	if !ok || totalWritten <= 0 {
		return nil
	}
	tbw := int64(float64(totalWritten) / (wearPct / 100.0))
	return &tbw
}

func (p *SCSISSDParser) ParseMetrics(output *SmartctlOutput) (*DeviceMetrics, error) {
	metrics := &DeviceMetrics{
		DeviceHash: ComputeDeviceHash(output, ""),
	}

	parseSCSIMetrics(metrics, output)

	if output.SCSIPctUsedEndurance != nil {
		wear := float64(*output.SCSIPctUsedEndurance)
		metrics.WearLevelPct = &wear
	}

	return metrics, nil
}

// ============================================
// 9. HELPER FUNCTIONS
// ============================================

func buildAttributeMap(table []ATASMARTAttribute) map[int]*ATASMARTAttribute {
	attrs := make(map[int]*ATASMARTAttribute)
	for i := range table {
		attrs[table[i].ID] = &table[i]
	}
	return attrs
}

// isHostWriteCounter reports whether an ATA attribute is a host-written
// byte counter. Attributes 174/175 are vendor-specific and must not be
// treated as write counters unless the drive actually names them so.
func isHostWriteCounter(v *ATASMARTAttribute) bool {
	n := v.Name
	return strings.Contains(n, "Host_Writes") || strings.Contains(n, "Writes_MiB") ||
		strings.Contains(n, "Total_LBAs_Written") || strings.Contains(n, "Lifetime_Writes")
}

func isHostReadCounter(v *ATASMARTAttribute) bool {
	n := v.Name
	return strings.Contains(n, "Host_Reads") || strings.Contains(n, "Reads_MiB") ||
		strings.Contains(n, "Total_LBAs_Read") || strings.Contains(n, "Lifetime_Reads")
}

func ComputeDeviceHash(output *SmartctlOutput, wwnFallback string) string {
	identity := strings.TrimSpace(output.SerialNumber)
	if identity == "" || identity == "000000000000" {
		if output.WWN != nil {
			identity = formatWWN(output.WWN)
		} else if output.LogicalUnitID != "" {
			identity = output.LogicalUnitID
		} else if wwnFallback != "" {
			identity = wwnFallback
		}
	}
	if identity == "" {
		identity = "unknown"
	}
	model := output.ModelName
	input := fmt.Sprintf("%s|%s", identity, model)
	hash := md5.Sum([]byte(input))
	return fmt.Sprintf("%x", hash)
}

func formatWWN(wwn *WWNInfo) string {
	if wwn == nil {
		return ""
	}
	fullWWN := (uint64(wwn.Naa) << 60) | (uint64(wwn.Oui) << 36) | wwn.ID
	return fmt.Sprintf("0x%016x", fullWWN)
}

func ataBytesPerLBA(output *SmartctlOutput) int64 {
	if output != nil && output.LogicalBlockSize > 0 {
		return output.LogicalBlockSize
	}
	return 512
}

func estimateSSDTBWWarranty(output *SmartctlOutput) *int64 {
	if output.ATASMARTAttributes == nil {
		return nil
	}
	attrs := buildAttributeMap(output.ATASMARTAttributes.Table)
	totalWritten, hasWritten := extractATABytesWritten(attrs, output)
	wearPct, hasWear := extractATAWearPct(attrs)

	if hasWritten && totalWritten > 0 && hasWear && wearPct > 0 {
		tbw := int64(float64(totalWritten) / (wearPct / 100.0))
		return &tbw
	}
	return nil
}

var tempMinMaxRe = regexp.MustCompile(`Min/Max\s+(-?\d+)/(-?\d+)`)

func extractATATempMinMax(attrs map[int]*ATASMARTAttribute, info *DeviceMeta) {
	for _, id := range []int{194, 190} {
		v := attrs[id]
		if v == nil || v.Raw.String == "" {
			continue
		}
		matches := tempMinMaxRe.FindStringSubmatch(v.Raw.String)
		if len(matches) == 3 {
			if min, err := strconv.Atoi(matches[1]); err == nil {
				info.ATAMinTemperatureCelsius = &min
			}
			if max, err := strconv.Atoi(matches[2]); err == nil {
				info.ATAMaxTemperatureCelsius = &max
			}
			return
		}
	}
}

func ComputeMetaHash(meta *DeviceMeta) string {
	metaCopy := *meta
	metaCopy.DeviceHash = ""
	metaCopy.SSDTBWWarranty = nil
	data, err := json.Marshal(metaCopy)
	if err != nil {
		return ""
	}
	hash := md5.Sum(data)
	return fmt.Sprintf("%x", hash)
}

func ComputeThresholdStatuses(output *SmartctlOutput, protocol string) (map[string]thresholds.SmartAttrThresholdResult, int) {
	switch {
	case strings.HasPrefix(protocol, "ata"):
		return computeAtaThresholds(output)
	case protocol == "nvme":
		return computeNvmeThresholds(output)
	case strings.HasPrefix(protocol, "scsi"):
		return computeScsiThresholds(output)
	default:
		return nil, thresholds.SMARTThresholdStatusPassed
	}
}

func computeAtaThresholds(output *SmartctlOutput) (map[string]thresholds.SmartAttrThresholdResult, int) {
	if output.ATASMARTAttributes == nil {
		return nil, thresholds.SMARTThresholdStatusPassed
	}

	attrMap := buildAttributeMap(output.ATASMARTAttributes.Table)
	inputs := make(map[int]*thresholds.AtaAttrInput)

	for id, attr := range attrMap {
		input := &thresholds.AtaAttrInput{
			Value:      attr.Value,
			RawValue:   attr.Raw.Value,
			RawString:  attr.Raw.String,
			WhenFailed: attr.WhenFailed,
		}

		inputs[id] = input
	}

	thresholds.PrepareAtaTransformedValues(inputs)

	return thresholds.ComputeAtaAttributeStatuses(inputs)
}

func computeNvmeThresholds(output *SmartctlOutput) (map[string]thresholds.SmartAttrThresholdResult, int) {
	if output.NVMESMARTHealth == nil {
		return nil, thresholds.SMARTThresholdStatusPassed
	}

	health := output.NVMESMARTHealth
	warnTemp, critTemp := 0, 0
	if output.NVMeCompositeTempThresh != nil {
		warnTemp = output.NVMeCompositeTempThresh.Warning
		critTemp = output.NVMeCompositeTempThresh.Critical
	} else if output.Temperature != nil {
		warnTemp = output.Temperature.OpLimitMax
		critTemp = output.Temperature.CriticalLimitMax
	}
	input := &thresholds.NvmeHealthInput{
		CriticalWarning:           health.CriticalWarning,
		Temperature:               health.Temperature,
		WarnCompTempThreshold:     warnTemp,
		CriticalCompTempThreshold: critTemp,
		AvailableSpare:            health.AvailableSpare,
		AvailableSpareThreshold:   health.AvailableSpareThreshold,
		PercentageUsed:            health.PercentageUsed,
		MediaErrors:               clampUint64ToInt64(health.MediaAndDataIntegrityErrors),
		NumErrLogEntries:          clampUint64ToInt64(health.ErrorInformationLogEntries),
	}

	return thresholds.ComputeNvmeAttributeStatuses(input)
}

func computeScsiThresholds(output *SmartctlOutput) (map[string]thresholds.SmartAttrThresholdResult, int) {
	input := &thresholds.ScsiAttrInput{}

	if output.SCSIGrownDefectList != nil {
		input.GrownDefectList = int64(*output.SCSIGrownDefectList)
	}

	if output.SCSIErrorCounters != nil {
		if output.SCSIErrorCounters.Read != nil {
			if output.SCSIErrorCounters.Read.ErrorsCorrectedByRereadsRewrites != nil {
				input.ReadErrorsCorrectedByRereads = clampUint64ToInt64(*output.SCSIErrorCounters.Read.ErrorsCorrectedByRereadsRewrites)
			}
			if output.SCSIErrorCounters.Read.TotalUncorrectedErrors != nil {
				input.ReadTotalUncorrectedErrors = clampUint64ToInt64(*output.SCSIErrorCounters.Read.TotalUncorrectedErrors)
			}
		}
		if output.SCSIErrorCounters.Write != nil {
			if output.SCSIErrorCounters.Write.ErrorsCorrectedByRereadsRewrites != nil {
				input.WriteErrorsCorrectedByRereads = clampUint64ToInt64(*output.SCSIErrorCounters.Write.ErrorsCorrectedByRereadsRewrites)
			}
			if output.SCSIErrorCounters.Write.TotalUncorrectedErrors != nil {
				input.WriteTotalUncorrectedErrors = clampUint64ToInt64(*output.SCSIErrorCounters.Write.TotalUncorrectedErrors)
			}
		}
	}

	return thresholds.ComputeScsiAttributeStatuses(input)
}
