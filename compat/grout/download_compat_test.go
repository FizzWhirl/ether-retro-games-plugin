//go:build compat

// Grout's download planning, driven against the plugin: the URL Grout builds for a game, followed
// as Grout's download manager follows it, must answer the game's bytes.
package download

import (
	"io"
	"net/http"
	"os"
	"testing"

	"grout/romm"
	"grout/settings"
)

func TestCompatDownload(t *testing.T) {
	base := os.Getenv("COMPAT_URL")
	if base == "" {
		t.Skip("COMPAT_URL not set")
	}
	// Signed in by a pairing code, as Grout's login does: Ether refuses an uncredentialed request.
	token, err := romm.ExchangeToken(base, "ABCD1234", false)
	if err != nil {
		t.Fatalf("pairing code exchange: %v", err)
	}
	auth := "Bearer " + token.RawToken
	c := romm.NewClient(base, romm.WithAuthHeader(auth))
	platforms, err := c.GetPlatforms()
	if err != nil || len(platforms) == 0 {
		t.Fatalf("platforms: %v", err)
	}
	checked := 0
	for _, platform := range platforms {
		page, err := c.GetRoms(romm.GetRomsQuery{PlatformIDs: []int{platform.ID}, Limit: 20, WithFiles: true})
		if err != nil {
			t.Fatalf("roms of %s: %v", platform.Slug, err)
		}
		for _, game := range page.Items {
			item, err := romItem(settings.Config{}, settings.Host{RootURI: base}, game, t.TempDir(), 0)
			if err != nil {
				t.Errorf("%s: Grout cannot plan its download: %v", game.Name, err)
				continue
			}
			// ui/download.go sends the host's Authorization header with every download.
			request, err := http.NewRequest(http.MethodGet, item.URL, nil)
			if err != nil {
				t.Fatalf("%s: %v", item.URL, err)
			}
			request.Header.Set("Authorization", auth)
			response, err := http.DefaultClient.Do(request)
			if err != nil {
				t.Errorf("%s: %s: %v", game.Name, item.URL, err)
				continue
			}
			n, _ := io.Copy(io.Discard, response.Body)
			response.Body.Close()
			if response.StatusCode != http.StatusOK || n == 0 {
				t.Errorf("%s: %s answered %d with %d bytes", game.Name, item.URL, response.StatusCode, n)
			}
			checked++
		}
	}
	if checked == 0 {
		t.Fatal("no game was downloaded")
	}
	t.Logf("%d games downloaded as Grout plans them", checked)
}
