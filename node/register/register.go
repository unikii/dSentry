package register

import (
	"context"
	"fmt"
	"log"

	"github.com/unikii/dsentry/node/api"
	"github.com/unikii/dsentry/node/config"
	"github.com/unikii/dsentry/node/logutil"
	"github.com/unikii/dsentry/node/scanner"
	"github.com/unikii/dsentry/node/smartctl"
	"github.com/unikii/dsentry/node/types"
)

// RegisterDevicesContext registers newly discovered devices with their
// identity, metadata, and one initial metrics sample.
//
// Raw SMART snapshots are deliberately not part of registration: they travel
// through the regular raw push so the hub's raw schedule and plain-text policy
// apply, and a registration cannot store the same scan twice (or fail the
// whole batch when one compressed snapshot is oversized).
func RegisterDevicesContext(
	ctx context.Context,
	apiClient *api.Client,
	stateManager *config.StateManager,
	nodeID int,
	scannedDevices []scanner.ScannedDevice,
) error {
	return RegisterDevicesWithOptions(ctx, apiClient, stateManager, nodeID, scannedDevices, true)
}

// RegisterDevicesWithOptions registers newly discovered devices, optionally
// omitting InitialMetrics when the caller is about to push the same cycle's
// metrics immediately afterwards (avoiding duplicate TSDB points).
func RegisterDevicesWithOptions(
	ctx context.Context,
	apiClient *api.Client,
	stateManager *config.StateManager,
	nodeID int,
	scannedDevices []scanner.ScannedDevice,
	includeInitialMetrics bool,
) error {
	state, err := stateManager.Load()
	if err != nil {
		return fmt.Errorf("loading state: %w", err)
	}

	var toRegister []types.DeviceRegistration
	deviceByHash := make(map[string]scanner.ScannedDevice)
	seenHashes := make(map[string]struct{})
	stateChanged := false

	for _, d := range scannedDevices {
		hash := d.DeviceHash
		if hash == "" {
			continue
		}
		if _, seen := seenHashes[hash]; seen {
			logutil.Debugf("Skipping duplicate device hash %s", hash)
			continue
		}
		seenHashes[hash] = struct{}{}

		if existing, exists := state.Devices[hash]; exists {
			// The caller only passes devices missing from local state, so
			// this is defensive: never re-register an already-known device.
			if existing.DeviceName == "" {
				existing.DeviceName = d.DeviceName
				state.Devices[hash] = existing
				stateChanged = true
			}
			continue
		}

		// Copy DeviceMeta so threshold enrichment never mutates the caller's struct.
		var metaCopy *smartctl.DeviceMeta
		if d.Meta != nil {
			copied := *d.Meta
			metaCopy = &copied
		}

		toRegister = append(toRegister, types.DeviceRegistration{
			DeviceHash: hash,
			MetaHash:   d.MetaHash,
			DeviceMeta: metaCopy,
		})
		deviceByHash[hash] = d
	}

	if len(toRegister) == 0 {
		if stateChanged {
			if err := stateManager.Save(state); err != nil {
				return fmt.Errorf("saving state after device discovery: %w", err)
			}
		}
		return nil
	}

	logutil.Debugf("Registering %d new devices", len(toRegister))

	for i := range toRegister {
		d := deviceByHash[toRegister[i].DeviceHash]

		parsed := d.Parsed
		if parsed == nil {
			if len(d.RawOutput) == 0 {
				log.Printf("Warning: no SMART JSON output for %s — registering metadata only", d.DeviceName)
				continue
			}
			parsed, err = smartctl.ParseOutput(d.RawOutput)
			if err != nil {
				log.Printf("Warning: failed to parse SMART output for %s during registration: %v", d.DeviceName, err)
				continue
			}
		}

		_, overallThresholdStatus := smartctl.ComputeThresholdStatuses(parsed.Output, parsed.Protocol)

		if meta, ok := toRegister[i].DeviceMeta.(*smartctl.DeviceMeta); ok && meta != nil {
			meta.SMARTThresholdStatus = overallThresholdStatus
			updatedHash := smartctl.ComputeMetaHash(meta)
			toRegister[i].MetaHash = updatedHash
			d.MetaHash = updatedHash
			deviceByHash[toRegister[i].DeviceHash] = d
		}

		if includeInitialMetrics {
			if parsed.MetricsErr != nil || parsed.Metrics == nil {
				logutil.Debugf("Metrics unavailable for %s during registration: %v", d.DeviceName, parsed.MetricsErr)
			} else {
				metricsCopy := *parsed.Metrics
				metricsCopy.DeviceHash = d.DeviceHash
				toRegister[i].InitialMetrics = &metricsCopy
			}
		}
	}

	resp, err := apiClient.RegisterDevicesContext(ctx, nodeID, toRegister)
	if err != nil {
		return fmt.Errorf("register devices API call failed: %w", err)
	}

	// Only persist devices the hub actually assigned a valid ID to. Leaving
	// unregistered devices out of state.Devices guarantees they are retried
	// instead of becoming zombie DeviceID=0 entries.
	//
	// Leave SmartStatus and ThresholdStatus at 0 so an initially failing disk
	// triggers an alert on the first collection cycle.
	registeredCount := 0
	for _, result := range resp.Payload {
		if result.DeviceID <= 0 {
			log.Printf("Warning: hub returned invalid device ID %d for hash %s — skipping", result.DeviceID, result.DeviceHash)
			continue
		}
		if d, ok := deviceByHash[result.DeviceHash]; ok {
			state.Devices[result.DeviceHash] = types.DeviceState{
				DeviceID:   result.DeviceID,
				DeviceName: d.DeviceName,
				MetaHash:   d.MetaHash,
			}
			registeredCount++
			stateChanged = true
		}
	}

	if stateChanged {
		if err := stateManager.Save(state); err != nil {
			return fmt.Errorf("saving state after registration: %w", err)
		}
	}

	logutil.Debugf("Successfully registered %d devices", registeredCount)
	return nil
}
