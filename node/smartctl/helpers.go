package smartctl

import (
	"bytes"
	"encoding/json"
	"fmt"

	"github.com/andybalholm/brotli"
)

type ParsedOutput struct {
	Output   *SmartctlOutput
	Protocol string
	Metrics  *DeviceMetrics
	Parser   ProtocolParser
	// MetricsErr is set when the SMART JSON parsed but its metrics could not
	// be extracted (e.g. a missing NVMe health log). Health status, metadata,
	// and raw output are still usable in that case; only the metrics are not.
	MetricsErr error
}

func ParseOutput(rawJSON []byte) (*ParsedOutput, error) {
	var output SmartctlOutput
	if err := json.Unmarshal(rawJSON, &output); err != nil {
		return nil, fmt.Errorf("unmarshal smartctl output: %w", err)
	}
	output.Normalize()

	protocol, err := DetectProtocol(&output)
	if err != nil {
		return nil, fmt.Errorf("detect protocol: %w", err)
	}

	parser, err := GetParser(protocol)
	if err != nil {
		return nil, fmt.Errorf("get parser for %s: %w", protocol, err)
	}

	// A metrics failure must not hide the SMART pass/fail status: health
	// monitoring must still emit status events when the attribute/health log
	// layout is unexpected.
	metrics, metricsErr := parser.ParseMetrics(&output)

	return &ParsedOutput{
		Output:     &output,
		Protocol:   protocol,
		Metrics:    metrics,
		Parser:     parser,
		MetricsErr: metricsErr,
	}, nil
}

// IsStandbyOutput reports whether smartctl exited early because the drive is
// spun down in standby/sleep mode (e.g. when -n standby is configured).
func IsStandbyOutput(rawJSON []byte) bool {
	if len(rawJSON) == 0 {
		return false
	}
	var probe struct {
		PowerMode *struct {
			Name string `json:"name"`
		} `json:"power_mode"`
		Smartctl *struct {
			ExitStatus int `json:"exit_status"`
			Messages   []struct {
				String string `json:"string"`
			} `json:"messages"`
		} `json:"smartctl"`
	}
	if err := json.Unmarshal(rawJSON, &probe); err != nil {
		return false
	}
	if probe.PowerMode != nil {
		switch probe.PowerMode.Name {
		case "STANDBY", "SLEEP", "IDLE_B", "IDLE_C":
			return true
		}
	}
	if probe.Smartctl != nil && (probe.Smartctl.ExitStatus&2) != 0 {
		for _, m := range probe.Smartctl.Messages {
			if containsStandbyPhrase(m.String) {
				return true
			}
		}
	}
	return false
}

func containsStandbyPhrase(msg string) bool {
	// Match smartctl's standard -n standby/sleep messages case-insensitively.
	for i := 0; i+7 <= len(msg); i++ {
		if eqFoldASCII(msg[i:i+7], "standby") {
			return true
		}
	}
	for i := 0; i+5 <= len(msg); i++ {
		if eqFoldASCII(msg[i:i+5], "sleep") {
			return true
		}
	}
	return false
}

func eqFoldASCII(a, b string) bool {
	if len(a) != len(b) {
		return false
	}
	for i := 0; i < len(a); i++ {
		ca, cb := a[i], b[i]
		if ca >= 'A' && ca <= 'Z' {
			ca += 'a' - 'A'
		}
		if cb >= 'A' && cb <= 'Z' {
			cb += 'a' - 'A'
		}
		if ca != cb {
			return false
		}
	}
	return true
}

func ComputeSmartStatus(output *SmartctlOutput) int {
	if output.SMARTStatus == nil {
		return 2
	}
	if output.SMARTStatus.Passed {
		return 0
	}
	return 1
}

func CompressRawOutput(rawJSON []byte, rawPlain []byte) ([]byte, error) {
	raw := map[string]string{
		"json": string(rawJSON),
	}
	if len(rawPlain) > 0 {
		raw["plain"] = string(rawPlain)
	}
	rawJSONBytes, err := json.Marshal(raw)
	if err != nil {
		return nil, err
	}

	var buf bytes.Buffer
	writer := brotli.NewWriter(&buf)
	if _, err := writer.Write(rawJSONBytes); err != nil {
		return nil, err
	}
	if err := writer.Close(); err != nil {
		return nil, err
	}

	return buf.Bytes(), nil
}
