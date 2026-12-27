// Exercises a RomM-compatible server with Grout's own client code.
//
// Every other test in this project calls the adapter's handle() directly, which
// proves routing but never the wire: struct tags, the query serialiser and the
// URL builders are all bypassed that way. This drives romm.Client, so the shapes
// are the real ones.
//
// Two servers are expected, because no single fixture has both enrichment and
// bytes. Checks a fixture cannot support are reported as SKIP, not FAIL: a
// catalogue without descriptions and a server with no scanned provider are both
// valid states, and treating them as defects would train the reader to ignore the
// output.
package main

import (
	"crypto/sha1"
	"fmt"
	"io"
	"net/http"
	"os"
	"strconv"
	"strings"
	"time"

	"grout/romm"
	"grout/settings"
)

var failures int

func pass(label string) { fmt.Printf("  PASS  %s\n", label) }

func fail(label, detail string) {
	failures++
	if detail != "" {
		fmt.Printf("  FAIL  %s\n        %s\n", label, detail)
		return
	}
	fmt.Printf("  FAIL  %s\n", label)
}

func skip(label string) { fmt.Printf("  SKIP  %s\n", label) }

func check(ok bool, label, detail string) {
	if ok {
		pass(label)
		return
	}
	fail(label, detail)
}

func main() {
	base := "http://127.0.0.1:8787"
	if len(os.Args) > 1 {
		base = os.Args[1]
	}
	// Port stays 0: Host.URL() appends Port to RootURI when it is non-zero, so
	// setting it produces "http://host:8787:80".
	host := settings.Host{DisplayName: "validator", RootURI: base}
	// Signed in first, as Grout's login does: the adapter is a token adapter, and Ether answers an
	// uncredentialed request 401 before the plugin unless it is a POST to a pairing path.
	host.Token = checkPairing(base)
	if host.Token == "" {
		fmt.Println("\nno token: nothing else can be checked")
		os.Exit(1)
	}
	client := romm.NewClientFromHost(host)

	if !checkHeartbeat(client) {
		fmt.Println("\nthe server is not answering; nothing else can be checked")
		os.Exit(1)
	}
	checkPlatforms(client)
	page := checkListing(client)
	checkMetadata(page.Items)
	checkDetail(client, page)
	checkByHash(client, page)
	checkDownload(host, page)
	checkRange(host, page)
	checkMultiFile(host, page)
	checkSaves(client, page.Items)

	fmt.Printf("\n%d failure(s)\n", failures)
	if failures > 0 {
		os.Exit(1)
	}
}

func checkHeartbeat(client *romm.Client) bool {
	fmt.Println("\nheartbeat")
	heartbeat, err := client.GetHeartbeat()
	if err != nil {
		fail("heartbeat answers", fmt.Sprint(err))
		return false
	}
	pass("heartbeat answers")
	check(heartbeat.System.Version != "", "version is present", heartbeat.System.Version)
	return true
}

func checkPlatforms(client *romm.Client) {
	fmt.Println("\nplatforms")
	platforms, err := client.GetPlatforms()
	check(err == nil, "platforms answer", fmt.Sprint(err))
	if err != nil {
		return
	}
	check(len(platforms) > 0, "platforms are returned", fmt.Sprint(len(platforms)))
	empty := 0
	for _, p := range platforms {
		if p.DisplayName() == "" {
			empty++
		}
	}
	check(empty == 0, "every platform has a display name", fmt.Sprint(empty, " blank"))
}

func checkListing(client *romm.Client) romm.PaginatedRoms {
	fmt.Println("\nroms")
	page, err := client.GetRoms(romm.GetRomsQuery{Limit: 20, Offset: 0})
	check(err == nil, "listing answers", fmt.Sprint(err))
	if err != nil {
		return page
	}
	check(page.Total > 0, "total is reported", fmt.Sprint(page.Total))
	check(len(page.Items) > 0, "items are returned", fmt.Sprint(len(page.Items)))

	// Paging must not lose or repeat an item: an offset client depends on it, and
	// filtering after pagination is exactly how it breaks.
	second, err := client.GetRoms(romm.GetRomsQuery{Limit: 10, Offset: 10})
	check(err == nil, "second page answers", fmt.Sprint(err))
	if err == nil && len(page.Items) >= 20 && len(second.Items) > 0 {
		first := map[int]bool{}
		for _, r := range page.Items[:10] {
			first[r.ID] = true
		}
		overlap := 0
		for _, r := range second.Items {
			if first[r.ID] {
				overlap++
			}
		}
		check(overlap == 0, "pages do not overlap", fmt.Sprint(overlap, " shared"))
		check(second.Total == page.Total, "totals agree across pages",
			fmt.Sprint(page.Total, " vs ", second.Total))
	}
	return page
}

func checkMetadata(items []romm.Rom) {
	fmt.Println("\nmetadata the client reads")
	var rich romm.Rom
	for _, r := range items {
		if r.Summary != "" && r.URLCover != "" {
			rich = r
			break
		}
	}
	if rich.ID == 0 {
		skip("this catalogue carries no enrichment")
		return
	}
	check(rich.Summary != "", "summary is decoded", rich.Name)
	pass("cover URL is decoded")
	check(len(rich.Metadatum.Genres) > 0, "genres are decoded",
		fmt.Sprint(rich.Metadatum.Genres))
	check(rich.Metadatum.FirstReleaseDate > 0, "release date is decoded",
		fmt.Sprint(rich.Metadatum.FirstReleaseDate))
}

func checkDetail(client *romm.Client, page romm.PaginatedRoms) {
	if len(page.Items) == 0 {
		return
	}
	fmt.Println("\nby id")
	detail, err := client.GetRom(page.Items[0].ID)
	check(err == nil, "detail answers", fmt.Sprint(err))
	if err != nil {
		return
	}
	host := settings.Host{RootURI: "http://example.invalid"}
	shots := detail.GetScreenshotURL(host)
	if shots == "" {
		skip("no screenshot for this game")
		return
	}
	check(strings.HasPrefix(shots, "http"), "GetScreenshotURL yields an absolute URL",
		shots)
}

func checkByHash(client *romm.Client, page romm.PaginatedRoms) {
	if len(page.Items) == 0 || len(page.Items[0].Files) == 0 {
		return
	}
	fmt.Println("\nby hash")
	item := page.Items[0]
	sha := item.Files[0].Sha1Hash
	if sha == "" {
		skip("the listing carries no sha1 for this item")
		return
	}
	byHash, err := client.GetRomByHash(romm.GetRomByHashQuery{Sha1Hash: sha})
	if err != nil {
		if strings.Contains(err.Error(), "no provider currently supplies") {
			// The availability gate. A hash the index has not seen is refused on
			// purpose, and a server with no scanned provider is a valid state.
			skip("by-hash refused by the availability gate")
			return
		}
		fail("by-hash answers", fmt.Sprint(err))
		return
	}
	pass("by-hash answers")
	check(byHash.ID == item.ID, "by-hash agrees with the listing",
		fmt.Sprint(byHash.ID, " vs ", item.ID))
}

func checkDownload(host settings.Host, page romm.PaginatedRoms) {
	if len(page.Items) == 0 {
		return
	}
	fmt.Println("\nbinary download")
	// Grout builds the content URL as /api/roms/{id}/content/{fs_name} and hands
	// it to its ArtFetcher, the same client that fetches artwork, so this proves
	// the byte path with the real headers.
	target := page.Items[0]
	contentURL := fmt.Sprintf("%s/api/roms/%d/content/%s",
		host.URL(), target.ID, strings.ReplaceAll(target.FsName, " ", "%20"))
	body, err := romm.NewArtFetcher(host, 0).Fetch(contentURL)
	if err != nil {
		if strings.Contains(err.Error(), "503") {
			skip("no provider supplies this game (503)")
			return
		}
		fail("content route returns bytes", fmt.Sprint(err))
		return
	}
	pass("content route returns bytes")
	check(len(body) > 0, "bytes are non-empty", fmt.Sprint(len(body)))
	if target.HasMultipleFiles {
		// The bytes are the assembled ZIP, not a file the DAT describes. Hashing
		// it against a part's sha1 would compare an archive to a disc; the parts
		// inside it are what verification covered, and that is checked in
		// checkMultiFile.
		skip("hashes are compared for single-file items; a set is a built ZIP")
		return
	}
	if len(target.Files) == 0 || target.Files[0].Sha1Hash == "" {
		return
	}
	// The hash is the point: a 200 with the wrong bytes is worse than a 503,
	// because it looks like success.
	want := target.Files[0].Sha1Hash
	got := fmt.Sprintf("%x", sha1.Sum(body))
	check(got == want, "served bytes hash to the DAT record",
		fmt.Sprintf("got %s want %s", got, want))
}

// checkRange proves RFC 7233 handling on the content route. A launcher resumes a
// dropped download with a Range header, and a server that ignores it either
// re-sends the whole file or truncates it — both look like a corrupt ROM.
func checkRange(host settings.Host, page romm.PaginatedRoms) {
	if len(page.Items) == 0 {
		return
	}
	fmt.Println("\nrange requests")
	target := page.Items[0]
	contentURL := fmt.Sprintf("%s/api/roms/%d/content/%s",
		host.URL(), target.ID, strings.ReplaceAll(target.FsName, " ", "%20"))

	req, err := http.NewRequest("GET", contentURL, nil)
	if err != nil {
		fail("range request is built", fmt.Sprint(err))
		return
	}
	req.Header.Set("Range", "bytes=0-9")
	req.Header.Set("Authorization", host.AuthHeader())
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		fail("range request answers", fmt.Sprint(err))
		return
	}
	defer resp.Body.Close()
	if resp.StatusCode == 503 {
		skip("no provider supplies this game (503)")
		return
	}
	check(resp.StatusCode == 206, "a range is answered with 206",
		fmt.Sprint(resp.StatusCode))
	body, _ := io.ReadAll(io.LimitReader(resp.Body, 4096))
	check(len(body) == 10, "the range is exactly the requested length",
		fmt.Sprintf("%d bytes", len(body)))
	check(strings.HasPrefix(resp.Header.Get("Content-Range"), "bytes 0-9/"),
		"Content-Range names the whole size", resp.Header.Get("Content-Range"))
}

// checkMultiFile verifies the set path with Grout's own fetcher. The adapter
// answers a multi-part item with a ZIP, and a launcher opens it only if the
// playlist is at the root — so a 200 whose bytes are not a ZIP is a failure that
// a status-code check alone would miss.
func checkMultiFile(host settings.Host, page romm.PaginatedRoms) {
	fmt.Println("\nmulti-file sets")
	var target romm.Rom
	found := false
	for _, item := range page.Items {
		if item.HasMultipleFiles {
			target, found = item, true
			break
		}
	}
	if !found {
		skip("this fixture has no multi-file item")
		return
	}
	contentURL := fmt.Sprintf("%s/api/roms/%d/content/%s",
		host.URL(), target.ID, strings.ReplaceAll(target.FsName, " ", "%20"))
	body, err := romm.NewArtFetcher(host, 0).Fetch(contentURL)
	if err != nil {
		if strings.Contains(err.Error(), "503") {
			skip("no provider supplies this set (503)")
			return
		}
		fail("a multi-file set is served", fmt.Sprint(err))
		return
	}
	pass("a multi-file set is served")
	check(len(body) > 4 && string(body[:2]) == "PK", "the set is a ZIP archive",
		fmt.Sprintf("%q", body[:min(4, len(body))]))
	check(target.FsName != "", "the item carries an fs_name", target.FsName)
}

// checkPairing walks the two ways Grout's login screen signs in, as Grout sends them: with no
// Authorization header, so Ether relays them to the plugin's pairing routes. A code is exchanged for
// a token, the token is used, and the device flow is started and polled. The local server approves
// every request and accepts any code; under Ether a signed-in person approves it on Connect apps, so
// against Ether set GROUT_PAIRING_CODE to a one-time code made there, and GROUT_DEVICE_WAIT_SECONDS
// to how long to poll while someone approves the user code printed.
// Returns the exchanged token, or "".
func checkPairing(base string) string {
	fmt.Println("pairing and token exchange")
	// Grout's launch and login ask the heartbeat with no token (romm/auth.go, ValidateConnection);
	// Ether relays it as a public path (publicPaths, v0.4.1-beta.1).
	if err := romm.NewClient(base).ValidateConnection(); err != nil {
		fail("an uncredentialed heartbeat answers", err.Error())
	} else {
		pass("an uncredentialed heartbeat answers")
	}
	beat, err := romm.NewClient(base).GetHeartbeat()
	check(err == nil && beat.SupportsDeviceAuth(), "the uncredentialed heartbeat offers device pairing", fmt.Sprint(err))
	code := os.Getenv("GROUT_PAIRING_CODE")
	if code == "" {
		code = "ABCD2345"
	}
	token, err := romm.ExchangeToken(base, code, false)
	if err != nil {
		fail("a pairing code exchanges for a token", fmt.Sprint(err))
		return ""
	}
	pass("a pairing code exchanges for a token")
	check(token.RawToken != "", "the token has a value", "")
	check(len(romm.MissingSyncScopes(token.Scopes)) == 0,
		"the token carries every scope save sync needs",
		fmt.Sprint(romm.MissingSyncScopes(token.Scopes)))

	pairHost := settings.Host{DisplayName: "validator", RootURI: base,
		Token: token.RawToken}
	pairClient := romm.NewClientFromHost(pairHost)
	check(pairClient.ValidateToken() == nil, "the paired token is accepted", "")
	user, err := pairClient.GetCurrentUser()
	check(err == nil && user.Username != "", "the username is readable",
		fmt.Sprint(err))

	// The other half of the same screen, and Grout's default for a 5.x server. Started with no
	// token, as auth.StartPairing does.
	anonymous := romm.NewClient(base)
	init, err := anonymous.InitDeviceAuth(romm.DeviceAuthInitRequest{
		ClientDeviceIdentifier: "validator", Name: "validator",
		Client: "grout", ClientVersion: "5.4.1",
		RequestedScopes: romm.DeviceAuthScopes,
	})
	if err != nil {
		fail("device pairing can be started", fmt.Sprint(err))
		return token.RawToken
	}
	pass("device pairing can be started")
	check(init.DeviceCode != "", "a device code is issued", "")
	check(init.UserCode != "", "a user code is issued", "")
	check(init.ExpiresIn > 0, "the code has a usable lifetime",
		fmt.Sprintf("%ds", init.ExpiresIn))

	fmt.Printf("  user code %s\n", init.UserCode)
	wait, _ := strconv.Atoi(os.Getenv("GROUT_DEVICE_WAIT_SECONDS"))
	deadline := time.Now().Add(time.Duration(wait) * time.Second)
	deviceToken, state, err := anonymous.PollDeviceToken(init.DeviceCode)
	for err == nil && state == romm.DeviceAuthPending && time.Now().Before(deadline) {
		time.Sleep(2 * time.Second)
		deviceToken, state, err = anonymous.PollDeviceToken(init.DeviceCode)
	}
	check(err == nil && state == romm.DeviceAuthSuccess,
		"polling the device code returns a token",
		fmt.Sprintf("state=%d err=%v", state, err))
	if err == nil && deviceToken != nil {
		check(deviceToken.AccessToken != "", "the device token has a value", "")
		check(deviceToken.DeviceID != "", "the device token names a device", "")
		check(len(romm.MissingSyncScopes(deviceToken.Scopes)) == 0,
			"the device token carries the sync scopes",
			fmt.Sprint(romm.MissingSyncScopes(deviceToken.Scopes)))
		deviceClient := romm.NewClientFromHost(settings.Host{DisplayName: "validator", RootURI: base, Token: deviceToken.AccessToken})
		_, err := deviceClient.GetDevice(deviceToken.DeviceID)
		check(err == nil, "the paired device is registered on its first signed-in request", fmt.Sprint(err))
	}
	return token.RawToken
}

func checkSaves(client *romm.Client, items []romm.Rom) {
	if len(items) == 0 {
		return
	}
	fmt.Println("\nsaves and devices")
	device, err := client.RegisterDevice(romm.RegisterDeviceRequest{
		Name: "validator", Platform: "linux", Client: "grout", ClientVersion: "5.4.1",
	})
	if err != nil {
		fail("device registers", fmt.Sprint(err))
		return
	}
	pass("device registers")
	check(device.ID != "", "device gets an id", device.ID)

	// `sync_enabled` is not in the registration response — Grout decodes only
	// device_id, name and created_at — so it is read back from the detail route
	// rather than asserted on a struct the endpoint never fills.
	if device.ID != "" {
		stored, err := client.GetDevice(device.ID)
		check(err == nil, "device detail answers", fmt.Sprint(err))
		if err == nil {
			check(stored.SyncEnabled, "sync is enabled by default", "")
			check(stored.Platform == "linux", "platform round-trips", stored.Platform)
		}
	}

	// A handheld re-registers on every launch; treating that as an insert would
	// fill the table with duplicates and make each sync look like a new machine.
	again, err := client.RegisterDevice(romm.RegisterDeviceRequest{
		Name: "validator", Platform: "linux", Client: "grout",
	})
	check(err == nil && again.ID == device.ID, "registering twice is idempotent",
		fmt.Sprintf("%s vs %s", device.ID, again.ID))

	summary, err := client.GetSaveSummary(items[0].ID)
	check(err == nil, "save summary answers", fmt.Sprint(err))
	if err == nil {
		check(summary.TotalCount >= 0, "summary reports a count",
			fmt.Sprint(summary.TotalCount))
	}

	negotiated, err := client.Negotiate(romm.SyncNegotiatePayload{
		DeviceID: device.ID,
		Saves: []romm.ClientSaveState{{
			RomID: items[0].ID, FileName: "validator.srm",
			ContentHash: "0", UpdatedAt: time.Now(), FileSizeBytes: 1,
		}},
	})
	check(err == nil, "negotiate answers", fmt.Sprint(err))
	if err != nil {
		return
	}
	// A save the server has never seen must be planned for upload, not download
	// and not silently ignored.
	upload := false
	for _, op := range negotiated.Operations {
		if op.FileName == "validator.srm" && op.Action == "upload" {
			upload = true
		}
	}
	check(upload, "an unknown save is planned for upload",
		fmt.Sprintf("%d operations", len(negotiated.Operations)))

	err = client.CompleteSession(negotiated.SessionID,
		romm.SyncCompletePayload{OperationsCompleted: 0, OperationsFailed: 0})
	check(err == nil, "session completes", fmt.Sprint(err))
}
