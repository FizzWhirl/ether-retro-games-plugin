//go:build compat

// Grout's own RomM client, driven against the plugin. Copied into Grout's `romm` package at the
// pinned commit by compat/run-grout.sh, so every request is built and every reply decoded by the
// code Grout ships. COMPAT_URL is the server's base, as a user types it into Grout.
package romm

import (
	"os"
	"path/filepath"
	"testing"
	"time"
)

func compatURL(t *testing.T) string {
	url := os.Getenv("COMPAT_URL")
	if url == "" {
		t.Skip("COMPAT_URL not set")
	}
	return url
}

func TestCompatAgainstServer(t *testing.T) {
	base := compatURL(t)

	// Grout's launch and login screen ask the heartbeat with no Authorization header (romm/auth.go,
	// ValidateConnection), which Ether relays as a public path; its version decides whether device
	// pairing is offered.
	if err := NewClient(base).ValidateConnection(); err != nil {
		t.Fatalf("the uncredentialed heartbeat: %v", err)
	}
	if beat, err := NewClient(base).GetHeartbeat(); err != nil || !beat.SupportsDeviceAuth() {
		t.Fatalf("the uncredentialed heartbeat does not offer device pairing: %v (%+v)", err, beat)
	}

	// Sign-in, both ways Grout offers.
	exchanged, err := ExchangeToken(base, "ABCD1234", false)
	if err != nil || exchanged.RawToken == "" {
		t.Fatalf("pairing code exchange: %v (%+v)", err, exchanged)
	}
	if missing := MissingSyncScopes(exchanged.Scopes); len(missing) > 0 {
		t.Errorf("the exchanged token lacks scopes Grout needs for save sync: %v", missing)
	}
	init, err := NewClient(base).InitDeviceAuth(DeviceAuthInitRequest{
		ClientDeviceIdentifier: "compat-device", Name: "Compat", Client: "grout", Platform: "linux", RequestedScopes: []string{"roms.read"},
	})
	if err != nil || init.DeviceCode == "" || init.UserCode == "" {
		t.Fatalf("device pairing init: %v (%+v)", err, init)
	}
	token, state, err := NewClient(base).PollDeviceToken(init.DeviceCode)
	if err != nil || state != DeviceAuthSuccess || token == nil || token.AccessToken == "" {
		t.Fatalf("device pairing poll: %v, state %d (%+v)", err, state, token)
	}

	c := NewClient(base, WithAuthHeader("Bearer "+exchanged.RawToken))
	heartbeat, err := c.GetHeartbeat()
	if err != nil || heartbeat.System.Version == "" {
		t.Fatalf("heartbeat: %v (%+v)", err, heartbeat)
	}
	if _, err := NewClient(base, WithAuthHeader("Bearer "+token.AccessToken)).GetCurrentUser(); err != nil {
		t.Fatalf("the device flow's token is refused: %v", err)
	}
	if user, err := c.GetCurrentUser(); err != nil || user.Username == "" {
		t.Fatalf("current user: %v (%+v)", err, user)
	}
	if _, err := c.GetConfig(); err != nil {
		t.Errorf("config: %v", err)
	}

	platforms, err := c.GetPlatforms()
	if err != nil || len(platforms) == 0 {
		t.Fatalf("platforms: %v (%d)", err, len(platforms))
	}
	platform := platforms[0]
	if platform.ID == 0 || platform.Slug == "" || platform.Name == "" {
		t.Errorf("platform without id, slug or name: %+v", platform)
	}
	if got, err := c.GetPlatform(platform.ID); err != nil || got.ID != platform.ID {
		t.Errorf("platform %d: %v", platform.ID, err)
	}
	if ids, err := c.GetPlatformIdentifiers(); err != nil || len(ids) == 0 {
		t.Errorf("platform identifiers: %v (%d)", err, len(ids))
	}

	page, err := c.GetRoms(GetRomsQuery{PlatformIDs: []int{platform.ID}, Limit: 50, WithFiles: true})
	if err != nil || len(page.Items) == 0 || page.Total == 0 {
		t.Fatalf("roms of %s: %v (%d items, total %d)", platform.Slug, err, len(page.Items), page.Total)
	}
	for _, rom := range page.Items {
		if rom.ID == 0 || rom.Name == "" || rom.FsName == "" || rom.PlatformID != platform.ID {
			t.Errorf("rom missing what Grout lists by: %+v", rom)
		}
		if !rom.HasMultipleFiles && len(rom.Files) == 0 {
			t.Errorf("rom %d has no files, so Grout cannot plan its download", rom.ID)
		}
	}
	rom := page.Items[0]
	detail, err := c.GetRom(rom.ID)
	if err != nil || detail.ID != rom.ID {
		t.Fatalf("rom %d: %v", rom.ID, err)
	}
	if ids, err := c.GetRomIdentifiers(); err != nil || len(ids) == 0 {
		t.Errorf("rom identifiers: %v (%d)", err, len(ids))
	}
	if len(detail.Files) > 0 && detail.Files[0].Sha1Hash != "" {
		if found, err := c.GetRomByHash(GetRomByHashQuery{Sha1Hash: detail.Files[0].Sha1Hash}); err != nil || found.ID != rom.ID {
			t.Errorf("rom by sha1: %v (found %d, want %d)", err, found.ID, rom.ID)
		}
	}

	if _, err := c.GetCollections(); err != nil {
		t.Errorf("collections: %v", err)
	}
	if _, err := c.GetSmartCollections(); err != nil {
		t.Errorf("smart collections: %v", err)
	}
	if _, err := c.GetVirtualCollections(); err != nil {
		t.Errorf("virtual collections: %v", err)
	}
	if _, err := c.GetFirmwareIdentifiers(); err != nil {
		t.Errorf("firmware identifiers: %v", err)
	}
	if _, err := c.GetFirmware(platform.ID); err != nil {
		t.Errorf("firmware of %s: %v", platform.Slug, err)
	}

	device, err := c.RegisterDevice(RegisterDeviceRequest{Name: "Compat", Platform: "linux", Client: "grout", ClientVersion: "compat"})
	if err != nil || device.ID == "" {
		t.Fatalf("register device: %v (%+v)", err, device)
	}
	if devices, err := c.GetDevices(); err != nil || len(devices) == 0 {
		t.Errorf("devices: %v (%d)", err, len(devices))
	}
	if _, err := c.GetDevice(device.ID); err != nil {
		t.Errorf("device %s: %v", device.ID, err)
	}

	// A save, round trip: upload, list, download, confirm, summary, then a sync session.
	saveFile := filepath.Join(t.TempDir(), "compat.srm")
	if err := os.WriteFile(saveFile, []byte("compat save bytes"), 0o644); err != nil {
		t.Fatal(err)
	}
	save, err := c.UploadSaveWithQuery(UploadSaveQuery{RomID: rom.ID, DeviceID: device.ID, Slot: "compat", Emulator: "compat"}, saveFile)
	if err != nil || save.ID == 0 || save.RomID != rom.ID {
		t.Fatalf("upload save: %v (%+v)", err, save)
	}
	if saves, err := c.GetSaves(SaveQuery{RomID: rom.ID}); err != nil || len(saves) == 0 {
		t.Errorf("saves of rom %d: %v (%d)", rom.ID, err, len(saves))
	}
	if bytes, err := c.DownloadSaveByID(save.ID, device.ID, false); err != nil || string(bytes) != "compat save bytes" {
		t.Errorf("download save %d: %v (%q)", save.ID, err, bytes)
	}
	if err := c.ConfirmSaveDownloaded(save.ID, device.ID); err != nil {
		t.Errorf("confirm save downloaded: %v", err)
	}
	if summary, err := c.GetSaveSummary(rom.ID); err != nil || summary.TotalCount == 0 {
		t.Errorf("save summary: %v (%+v)", err, summary)
	}
	negotiated, err := c.Negotiate(SyncNegotiatePayload{DeviceID: device.ID, Saves: []ClientSaveState{{
		RomID: rom.ID, FileName: "compat.srm", Slot: "compat", Emulator: "compat", UpdatedAt: time.Now().Add(-time.Hour), FileSizeBytes: 17,
	}}})
	if err != nil || negotiated.SessionID == 0 {
		t.Fatalf("sync negotiate: %v (%+v)", err, negotiated)
	}
	if err := c.CompleteSession(negotiated.SessionID, SyncCompletePayload{OperationsCompleted: len(negotiated.Operations)}); err != nil {
		t.Errorf("sync complete: %v", err)
	}
}
