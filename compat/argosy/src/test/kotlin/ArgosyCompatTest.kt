// Argosy's own Retrofit interface and Moshi models (compiled from its checkout), driven against a
// server as Argosy drives it. Moshi is strict where Argosy is: a non-null field that is missing or
// null fails the whole response, which is the failure a device shows as "sync failed".
package com.nendo.argosy.data.remote.romm

import com.squareup.moshi.Moshi
import kotlinx.coroutines.runBlocking
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.MultipartBody
import okhttp3.OkHttpClient
import okhttp3.RequestBody.Companion.toRequestBody
import retrofit2.Response
import retrofit2.Retrofit
import retrofit2.converter.moshi.MoshiConverterFactory
import java.net.URLEncoder
import java.time.Instant
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue
import kotlin.test.fail

class ArgosyCompatTest {
    private val base = System.getProperty("compat.url").orEmpty().trimEnd('/') + "/"

    /** As `RomMApiFactory` builds it: plain Moshi, OkHttp following redirects. */
    private fun api(token: String? = null): RomMApi {
        val client = OkHttpClient.Builder().addInterceptor { chain ->
            val request = chain.request().newBuilder()
            if (token != null) request.header("Authorization", "Bearer $token")
            chain.proceed(request.build())
        }.build()
        return Retrofit.Builder().baseUrl(base).client(client)
            .addConverterFactory(MoshiConverterFactory.create(Moshi.Builder().build()))
            .build().create(RomMApi::class.java)
    }

    private fun <T> ok(what: String, response: Response<T>): T {
        if (!response.isSuccessful) fail("$what answered ${response.code()}: ${response.errorBody()?.string()?.take(300)}")
        return response.body() ?: fail("$what answered ${response.code()} with no body")
    }

    /** `RomMApiClient.buildRomsQueryParams`, as the library sync calls it. */
    private fun romsQuery(platformId: Long? = null, offset: Int = 0, updatedAfter: Instant? = null) = buildMap {
        platformId?.let { put("platform_ids", it.toString()) }
        updatedAfter?.let { put("updated_after", it.toString()) }
        put("order_by", "id"); put("order_dir", "asc"); put("limit", "100"); put("offset", offset.toString())
        put("with_char_index", "false"); put("with_filter_values", "false"); put("with_files", "true")
    }

    @Test
    fun `Argosy signs in, syncs the library, downloads and syncs a save`() = runBlocking {
        if (base == "/") fail("pass -Purl=<server base>")
        val anonymous = api()

        // Argosy asks the heartbeat with no token at every connect and before pairing
        // (RomMConnectionManager.connectAt, beginDeviceAuth); Ether relays it as a public path.
        ok("the uncredentialed heartbeat", anonymous.heartbeat())
        // Sign-in, both ways Argosy offers: device pairing first, then the pairing-code fallback.
        val init = ok("device auth init", anonymous.deviceAuthInit(RomMDeviceAuthInitRequest(
            clientDeviceIdentifier = "compat-device", name = "Compat", clientVersion = "compat", requestedScopes = listOf("roms.read"))))
        val token = ok("device auth token", anonymous.deviceAuthToken(RomMDeviceAuthTokenRequest(init.deviceCode)))
        assertTrue(token.accessToken.isNotEmpty() && token.deviceId.isNotEmpty(), "device token: $token")
        val exchanged = ok("pairing code exchange", anonymous.exchangePairingCode(RomMPairingExchangeRequest("ABCD1234")))
        assertTrue(exchanged.rawToken.isNotEmpty())

        val api = api(token.accessToken)
        val heartbeat = ok("heartbeat", api.heartbeat())
        println("server reports ${heartbeat}")
        ok("the exchanged token", api(exchanged.rawToken).getCurrentUser())
        val user = ok("current user", api.getCurrentUser())
        println("signed in as $user")
        ok("permissions", api.getMyPermissions())

        // The library sync: platforms, then every platform's roms paged, then the changes pass and the
        // Steam pass, then the delete list.
        val platforms = ok("platforms", api.getPlatforms())
        assertTrue(platforms.isNotEmpty(), "no platforms")
        ok("platform identifiers", api.getPlatformIdentifiers())
        var games = 0
        lateinit var game: RomMRom
        for (platform in platforms) {
            ok("platform ${platform.id}", api.getPlatform(platform.id))
            var offset = 0
            while (true) {
                val page = ok("roms of ${platform.id} at $offset", api.getRoms(romsQuery(platform.id, offset)))
                page.items.forEach { assertEquals(platform.id, it.platformId, "rom ${it.id} listed under another platform") }
                games += page.items.size
                if (page.items.isNotEmpty()) game = page.items.first()
                if (page.items.size < 100) break
                offset += page.items.size
            }
        }
        assertTrue(games > 0, "no games listed")
        val changed = ok("changes pass", api.getRoms(romsQuery(updatedAfter = Instant.now().minusSeconds(86_400))))
        println("changes pass: ${changed.items.size} of ${changed.total}")
        val physical = ok("Steam pass", api.getRoms(romsQuery() + mapOf("physical" to "true", "metadata_providers" to "steam")))
        assertTrue(physical.items.none { !it.isPhysical } || physical.items.isEmpty(), "the Steam pass listed games that are not physical")
        val identifiers = ok("rom identifiers", api.getRomIdentifiers())
        assertTrue(game.id in identifiers, "the delete list leaves out a listed game")
        ok("collections", api.getCollections())
        ok("smart collections", api.getSmartCollections())

        // One game: its detail, then its bytes as the download manager asks for them.
        val detail = ok("rom ${game.id}", api.getRom(game.id))
        val name = detail.fileName ?: fail("rom ${game.id} has no fs_name")
        val download = api.downloadRom(game.id, URLEncoder.encode(name, "UTF-8").replace("+", "%20"))
        val bytes = ok("download of $name", download).bytes()
        assertTrue(bytes.isNotEmpty(), "download of $name was empty")

        // Device registration (a code sign-in registers; a device-flow one never does), then a save
        // upload and save sync with the id the device flow answered, as `finalizeDeviceAuth` keeps it.
        ok("register device", api.registerDevice(RomMDeviceRegistration(name = "Compat", clientVersion = "compat")))
        ok("devices", api.getDevices())
        val deviceId = token.deviceId
        ok("claim installs", api.claimInstallRequests(deviceId))
        val saveBody = "compat save bytes".toByteArray()
        val part = MultipartBody.Part.createFormData("saveFile", "compat.srm", saveBody.toRequestBody("application/octet-stream".toMediaType()))
        val save = ok("upload save", api.uploadSaveWithDevice(romId = game.id, emulator = "compat", deviceId = deviceId, slot = "compat", saveFile = part))
        assertEquals(game.id, save.romId)
        assertTrue(ok("saves of the game", api.getSavesByRom(game.id)).any { it.id == save.id }, "the uploaded save is not listed")
        ok("save ${save.id}", api.getSave(save.id))
        val content = ok("save content", api.downloadSaveContent(save.id)).bytes()
        assertTrue(content.contentEquals(saveBody), "save content changed on the way")
        ok("confirm save downloaded", api.confirmSaveDownloaded(save.id, RomMDeviceIdRequest(deviceId)))
        val negotiated = ok("sync negotiate", api.negotiateSync(RomMSyncNegotiatePayload(
            deviceId = deviceId,
            saves = listOf(RomMClientSaveState(romId = game.id, fileName = "compat.srm", slot = "compat", emulator = "compat",
                updatedAt = Instant.now().minusSeconds(3_600).toString(), fileSizeBytes = saveBody.size.toLong())))))
        ok("sync complete", api.completeSyncSession(negotiated.sessionId, RomMSyncCompletePayload(operationsCompleted = negotiated.operations.size)))

        // A save state as `StateCacheManager.uploadStateToRomM` syncs it: 3.12 reads the server's copy before
        // each upload and sends a new state when its `updated_at` is later than the one the upload answered.
        fun statePart(field: String, file: String, body: ByteArray) =
            MultipartBody.Part.createFormData(field, file, body.toRequestBody("application/octet-stream".toMediaType()))
        val state = ok("upload state", api.uploadState(game.id, "compat", statePart("stateFile", "compat.state", "first".toByteArray())))
        val onServer = ok("state ${state.id}", api.getState(state.id))
        assertEquals(state.updatedAt, onServer.updatedAt, "a state read back looks changed by another device")
        val updated = ok("update state", api.updateState(state.id, statePart("stateFile", "compat.state", "second".toByteArray())))
        assertEquals(state.id, updated.id)
        assertEquals(updated.updatedAt, ok("state ${state.id}", api.getState(state.id)).updatedAt, "an updated state looks changed by another device")
        assertTrue(ok("states of the game", api.getStatesByRom(game.id)).any { it.id == state.id }, "the uploaded state is not listed")
        val statePath = updated.downloadPath ?: fail("state ${state.id} has no download_path")
        assertTrue(ok("state content", api.downloadRaw(statePath.trimStart('/'))).bytes().contentEquals("second".toByteArray()), "state content changed on the way")
        ok("delete state", api.deleteStates(RomMDeleteStatesRequest(listOf(state.id))))
        assertEquals(404, api.getState(state.id).code(), "a deleted state is 404, on which Argosy uploads it as a new one")
        println("listed $games games; downloaded ${bytes.size} bytes of $name; save ${save.id} round-tripped")
    }
}
