// Argosy's own library sync filters (`RomMSyncFilter.shouldSyncRom`) and its hack and translation
// classes (`RomMSiblingIdentity`), compiled from its checkout and run on what the plugin lists: one
// release of each kind the filters act on (`hosted/scripts/serve-fixture.ts`).
package com.nendo.argosy.data.remote.romm

import com.nendo.argosy.data.preferences.RegionFilterMode
import com.nendo.argosy.data.preferences.SyncFilterPreferences
import com.squareup.moshi.Moshi
import kotlinx.coroutines.runBlocking
import okhttp3.OkHttpClient
import retrofit2.Response
import retrofit2.Retrofit
import retrofit2.converter.moshi.MoshiConverterFactory
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.fail

class ArgosySyncFiltersTest {
    private val base = System.getProperty("compat.url").orEmpty().trimEnd('/') + "/"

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

    /** Every filter off: what each single filter below is added to. */
    private val none = SyncFilterPreferences(excludeBeta = false, excludePrototype = false, excludeDemo = false, excludeHack = false, excludeUnofficial = false)

    /** Each filter Argosy offers, alone. */
    private val single = mapOf(
        "beta" to none.copy(excludeBeta = true),
        "prototype" to none.copy(excludePrototype = true),
        "demo" to none.copy(excludeDemo = true),
        "hack" to none.copy(excludeHack = true),
        "unlicensed" to none.copy(excludeUnofficial = true),
        "include USA" to none.copy(enabledRegions = listOf("USA"), regionMode = RegionFilterMode.INCLUDE),
    )

    @Test
    fun `Argosy's sync filters drop what they name and keep the rest`() = runBlocking {
        if (base == "/") fail("pass -Purl=<server base>")
        val anonymous = api()
        val init = ok("device auth init", anonymous.deviceAuthInit(RomMDeviceAuthInitRequest(
            clientDeviceIdentifier = "compat-filters", name = "Compat", clientVersion = "compat", requestedScopes = listOf("roms.read"))))
        val api = api(ok("device auth token", anonymous.deviceAuthToken(RomMDeviceAuthTokenRequest(init.deviceCode))).accessToken)

        val roms = buildList {
            for (platform in ok("platforms", api.getPlatforms())) {
                var offset = 0
                while (true) {
                    val page = ok("roms of ${platform.id}", api.getRoms(mapOf(
                        "platform_ids" to platform.id.toString(), "order_by" to "id", "order_dir" to "asc", "limit" to "100",
                        "offset" to offset.toString(), "with_char_index" to "false", "with_filter_values" to "false", "with_files" to "true")))
                    addAll(page.items)
                    if (page.items.size < 100) break
                    offset += page.items.size
                }
            }
        }
        fun rom(title: String) = roms.firstOrNull { it.name.startsWith(title) } ?: fail("$title is not listed: ${roms.map { it.name }}")

        // Each release, the filters that drop it, and how Argosy files it among its siblings.
        val expected = listOf(
            Triple("Alpha Quest (USA)", setOf<String>(), "game"),
            // "Beta" in a game's name is not a beta.
            Triple("Beta Racer (Europe)", setOf("include USA"), "game"),
            Triple("Epsilon Run (USA) (Beta)", setOf("beta"), "game"),
            Triple("Eta Lander (NTSC, prototype)", setOf("prototype"), "game"),
            Triple("Theta Drive (USA) (Kiosk)", setOf("demo"), "game"),
            Triple("Iota Blocks (World) (Aftermarket) (Unl)", setOf("unlicensed", "include USA"), "game"),
            Triple("Kappa Saga (Japan)", setOf("include USA"), "translation"),
            Triple("Lambda Lines (Poland)", setOf("include USA"), "game"),
            Triple("Gamma Puzzle (World) [h1]", setOf("hack", "include USA"), "hack"),
            // TOSEC names a hack in a way Argosy's own hack rule does not read; its tag says it.
            Triple("Mu Maze [h FLT - Group]", setOf("hack"), "hack"),
            // A group that only looks like a hack, a credit or a phrase that only starts like an
            // unlicensed release, written so Argosy's name rules do not read them; a bootleg is one.
            Triple("Nu Paint (USA) (HD)", setOf(), "game"),
            Triple("Xi Raid (USA) [Pirate Software Ltd]", setOf(), "game"),
            Triple("Omicron Run [Unlimited Lives] (USA)", setOf(), "game"),
            Triple("Pi Fighters (USA) (bootleg)", setOf("unlicensed"), "game"),
            // Homebrew is none of pirate, unlicensed or aftermarket.
            Triple("Zeta Blaster (World) (Homebrew)", setOf("include USA"), "game"),
        )
        val wrong = mutableListOf<String>()
        for ((title, drops, kind) in expected) {
            val listed = rom(title)
            val dropped = single.filter { (_, filters) -> !RomMSyncFilter.shouldSyncRom(listed, filters) }.keys
            if (dropped != drops) wrong += "$title (tags ${listed.tags}, regions ${listed.regions}): dropped by $dropped, expected $drops"
            val filed = when {
                RomMSiblingIdentity.isTranslation(listed) -> "translation"
                RomMSiblingIdentity.isHack(listed) -> "hack"
                else -> "game"
            }
            if (filed != kind) wrong += "$title (tags ${listed.tags}): filed as $filed, expected $kind"
        }
        // Argosy's defaults drop betas, prototypes and demos.
        val byDefault = expected.map { it.first }.filter { !RomMSyncFilter.shouldSyncRom(rom(it), SyncFilterPreferences()) }.toSet()
        val dropsByDefault = setOf("Epsilon Run (USA) (Beta)", "Eta Lander (NTSC, prototype)", "Theta Drive (USA) (Kiosk)")
        if (byDefault != dropsByDefault) wrong += "the defaults dropped $byDefault, expected $dropsByDefault"
        assertEquals(listOf(), wrong, wrong.joinToString("\n"))
        println("Argosy's sync filters: ${expected.size} releases each dropped by the filters naming it")
    }
}
