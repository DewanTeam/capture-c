# SuperpowerPlugin — Universal Paper/Purpur + PaperProxy JAR

One Java 25 JAR contains both platform entrypoints:

- Paper/Purpur backend: optional family auto-transfer, optional NeoCityFilter chat replacement, and opt-in Superpower/RankShop.
- Velocity/PaperProxy companion: requests the native transfer cookie and routes the player to an approved origin backend.
- The HidenCloud process manager/multiplexer remains a separate standalone JAR.

## Compatibility

- Java 25.
- Paper/Purpur API baseline 26.1.2+; built against Paper API 26.1.2.
- Velocity/PaperProxy API baseline 3.4.0.
- ViaVersion and ViaBackwards remain proxy-side dependencies.
- The setup is designed to keep player-info-forwarding-mode set to none.

Both platform descriptors are packaged in the same JAR: paper-plugin.yml and the generated velocity-plugin.json. This build has passed GitHub Actions compilation and archive inspection, but still needs live testing on your exact PaperProxy and Purpur servers.

## Backend setup

1. Put SuperpowerPlugin.jar in the backend plugins folder.
2. Start once to generate plugins/SuperpowerPlugin/config.yml.
3. All optional modules default to disabled.
4. To enable family routing, set modules.family-routing.enabled to true and fill in family-routing.server-id, family-routing.transfer-target, trusted-proxy-peers, and direct-bypass-hosts.

Example UCAHub settings (replace the peer placeholder with the actual raw TCP peer address observed by UCAHub):

    modules:
      family-routing:
        enabled: true
    family-routing:
      server-id: ucahub
      transfer-target:
        host: uca.pwna.cc.cd
        port: 25565
      trusted-proxy-peers:
        - REPLACE_WITH_BACKEND_OBSERVED_PROXY_IP
      direct-bypass-hosts:
        - direct.ucahub.mysrv.us

Accepted trusted-proxy-peers values are exact IPs, hostnames, and IPv4/IPv6 CIDR ranges. If the list is empty, automatic transfer fails closed to prevent loops. Temporarily enable family-routing.debug.log-peer-addresses to see the peer address your backend actually receives.

Family routing runs at Paper's initial configuration connection event, before the ordinary join/login flow. Floodgate players are ignored. The backend stores its server ID in a transfer cookie; the cookie is only a routing hint and is not authentication.

The direct-bypass-hosts setting is useful for a direct hostname that should never auto-transfer, such as a staff/admin endpoint.

## PaperProxy setup

Put the same SuperpowerPlugin.jar in PaperProxy's plugins folder. Start once to generate plugins/SuperpowerPlugin/config.properties, then set origin-router.enabled=true. Its cookie namespace/key must match the backend settings. allowed-servers must contain exact backend names from velocity.toml.

Example proxy config:

    origin-router.enabled=true
    cookie.namespace=network
    cookie.key=origin_server
    cookie.request-timeout-ms=1500
    fallback-server=bushsmp
    allowed-servers=bushsmp,ucahub,daybreak,riely
    log.cookie-decisions=true

If no valid origin cookie arrives, the proxy preserves its normal initial server/fallback. Cookie values are matched only against the explicit allowed-servers list. No Redis service or shared Redis secret is required.

## Optional NeoCityFilter

The module and filter are disabled by default. Enable modules.neocity-filter.enabled and chat-filter.enabled, then set chat-filter.target and chat-filter.replacement. This is the lightweight chat text replacement only; the previous Redis ticket handoff and Bedrock auto-login feature are not automatically enabled.

## Optional anonymous assassin death messages

Enable this module on the backend where the feature should apply:

```yaml
modules:
  assassin-death-messages:
    enabled: true
```

When a player is killed by another player who was invisible when they dealt the damage, the public death message becomes `<victim> was killed by an assassin using <item>`. The same anonymous message is used on the death screen. The attacker's held item name is shown (including a custom item name); an empty main hand is shown as `their fists`. Normal Minecraft death messages are left unchanged for visible attackers. Player-owned projectiles are attributed to their shooter.

The module is independent of Vault, LuckPerms, CommandAPI, and the Superpowers/RankShop modules. It is disabled by default so other backends using the universal JAR are not changed unintentionally.

## Optional Superpowers and RankShop

The generated default config intentionally contains no power catalogue or rank catalogue. This prevents installing the universal plugin on partner backends from activating Superpowers accidentally.

On BushSMP only, set modules.superpowers.enabled to true and append the required superpowers, cooldowns, economy, and/or ranks configuration sections. Vault plus an economy provider is required for purchases; LuckPerms is required when ranks are configured; CommandAPI 12.x is required for these command modules. DialogEngine 0.8.x is optional and provides native dialogs and the G Quick Action launcher.

The ᴛᴋ currency symbol is configured with economy.currency-symbol in the BushSMP-only configuration. The sample rank names, prices, group IDs, and additional perks are provisional until Dead Bush confirms the final catalogue. The confirmed duration progression is 30 seconds base, then +2/+4/+6 seconds for the three sample ranks.

Available commands appear only when their corresponding module/configuration is active:

- /autotransfer, /autotransfer on, /autotransfer off, /autotransfer toggle, /autotransfer status.
- /superpower, /superpower help, /superpower shop, /superpower buy <power_id>, /superpower gift <online_player> <power_id>, /superpower give <online_player> <power_id> (staff only), /superpower dismiss, /superpower reload.
- /rankshop, /rankshop buy <rank_id>, /rankshop gift <online_player> <rank_id>, /rankshop benefits. Superpower gifting and rank gifting are separate commands and use separate catalogues.

DialogEngine menus use [back] for navigation and Close for exit. If DialogEngine is absent, command-based shop fallbacks remain available.

## AnimatedScoreboard to TAB

The old `archive.zip` contained AnimatedScoreboard's active `defaultscoreboard`: BushSMP title, Tokens balance, Jobs, and online count. A TAB header/footer migration template is included at `docs/TAB-header-footer.yml`.

Merge its `header-footer` and `scoreboard.enabled: false` sections into the existing `plugins/TAB/config.yml`; do not replace the whole TAB config. Header/footer is displayed as part of the vanilla player list while the player holds Tab. The old AnimatedScoreboard sidebar is not recreated.

The migrated balance line appends `ᴛᴋ` to `%vault_eco_balance_commas%`. This only changes the TAB display. Spawn Top Money holograms are managed by a separate hologram/leaderboard plugin; that configuration was not present in `archive.zip`, so its dollar-sign formatting has not been changed yet.

## Build

Use JDK 25 and the checked-in Gradle Wrapper:

    ./gradlew --no-daemon clean build

The universal plugin output is build/libs/SuperpowerPlugin.jar. The single repository workflow builds with the wrapper and only publishes/deploys from main; feature and pull-request builds are build-only.

## Live-test checklist

1. Start PaperProxy with the JAR while origin routing is disabled.
2. Start one test backend with family routing enabled and a verified trusted-proxy-peers entry.
3. Verify direct-bypass host and Floodgate bypass.
4. Verify cookie routing for every forced-host destination and fallback routing when no cookie exists.
5. Enable Superpowers on BushSMP only, after confirming the economy provider and LuckPerms group catalogue.

The separate HidenCloud manager/multiplexer is not part of this plugin JAR. Its PROXY-v2/CIDR normalisation, single-file command journal, and companion-plugin updater are separate manager tasks.

## Superpower activator and gameplay controls

The plugin never creates, gives, or gifts an activator item. Players must obtain an ordinary diamond themselves and rename it in an anvil to the exact configured name:

```yaml
activator:
  name: "Superpower Activator"
```

The anvil result is marked by the plugin only when it is a diamond with that name. Right-click that diamond to activate the superpower assigned to the player. `/superpower item` and `/superpower giveitem` are not commands.

- **Purchase:** `/superpower buy <power_id>`
- **Paid gift:** `/superpower gift <online_player> <power_id>`
- **Staff grant:** `/superpower give <online_player> <power_id>` (requires `superpower.admin` or operator)
- **Rank purchase/gift:** use `/rankshop buy <rank_id>` and `/rankshop gift <online_player> <rank_id>`; these remain rank operations.

Firey remains a harmless particle projectile visual. It does not damage entities or blocks, so no terrain restoration is necessary. Magneto lets the player descend while sneaking and resumes hovering when sneak is released. Frozen applies the freeze overlay, creates a temporary two-block-high ice-display cage, and restricts movement until it melts; it does not replace world blocks. Arise summons temporary zombies that target players other than their owner and hostile Monster mobs.

## DialogEngine and the G key

The launcher dialog already declares a Quick Actions launcher. To make G open it:

1. Install and enable DialogEngine on the backend where SuperpowerPlugin and the menus are enabled.
2. Use a supported server (DialogEngine documents Paper/Spigot/Folia 1.21.7+) and a Minecraft client 1.21.6 or newer.
3. Start the server once so DialogEngine generates its data folder, then check `plugins/SuperpowerPlugin/dialogs/shop.yml` contains `launcher.quick-action.mode: launcher`.
4. Run `/de reload` and restart the server after changing Quick Actions settings; DialogEngine generates/reads the `dialogengine_quick` datapack during server startup.
5. Check `/datapack list enabled` to confirm the DialogEngine Quick Actions datapack is enabled.
6. On the client, check Options → Controls → Key Binds and confirm the Quick Actions key is bound to G. Press G and select **BushSMP Menu**, then **Open**.

If G does nothing, first confirm the player's client is 1.21.6+, the backend is 1.21.7+, DialogEngine is enabled, and the Quick Actions datapack is enabled. `/rankshop` and `/superpower` remain available as direct menu commands even when G is unavailable.

## BushSMP resource pack

A single merged resource pack is generated as `bushsmp.zip` for the server's single `server.properties` `resource-pack=` URL. Each build starts from the currently published BushSMP pack (which already contains the logo assets and previous instrument resources), merges in the current NoteBlockAPI Instruments resources without overwriting existing BushSMP files, and regenerates a 256×256 `pack.png` from the BushSMP website logo. Third-party attribution and licence files are included in the pack. After the GitHub Actions resource-pack job succeeds, use:

`https://github.com/DewanTeam/capture-c/releases/download/latest/bushsmp.zip`

The workflow also publishes `bushsmp.sha1`; copy its 40-character value into `resource-pack-sha1=` in `server.properties`. The workflow only publishes to the GitHub Release; it does not upload the pack to a game server.
