package com.bushsmp.superpower;

import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.format.NamedTextColor;
import org.bukkit.entity.Entity;
import org.bukkit.entity.Player;
import org.bukkit.entity.Projectile;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.entity.EntityDamageByEntityEvent;
import org.bukkit.event.entity.PlayerDeathEvent;
import org.bukkit.event.player.PlayerQuitEvent;

import java.util.HashMap;
import java.util.Map;
import java.util.UUID;

/**
 * Hides the identity of a player who was invisible when they last damaged
 * the victim, replacing the public and death-screen death messages.
 */
public final class AssassinDeathMessageModule implements Listener {
    private final Map<UUID, LastPlayerHit> lastPlayerHits = new HashMap<>();

    public AssassinDeathMessageModule(SuperpowerPlugin plugin) {
        plugin.getServer().getPluginManager().registerEvents(this, plugin);
    }

    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    public void onPlayerDamage(EntityDamageByEntityEvent event) {
        if (!(event.getEntity() instanceof Player victim)) return;

        Player attacker = resolvePlayerAttacker(event.getDamager());
        if (attacker == null) return;

        lastPlayerHits.put(victim.getUniqueId(), new LastPlayerHit(
                attacker.getUniqueId(),
                attacker.isInvisible()
        ));
    }

    @EventHandler(priority = EventPriority.HIGHEST, ignoreCancelled = true)
    public void onPlayerDeath(PlayerDeathEvent event) {
        Player victim = event.getEntity();
        LastPlayerHit lastHit = lastPlayerHits.remove(victim.getUniqueId());
        Player killer = victim.getKiller();
        if (killer == null) return;

        boolean invisibleAtHit;
        if (lastHit != null && lastHit.attackerId().equals(killer.getUniqueId())) {
            invisibleAtHit = lastHit.invisible();
        } else {
            // Fallback for damage sources Paper attributes to a player but
            // that are not represented by EntityDamageByEntityEvent.
            invisibleAtHit = killer.isInvisible();
        }

        if (!invisibleAtHit) return;

        Component anonymousMessage = victim.displayName()
                .append(Component.text(" was killed by an assassin", NamedTextColor.RED));

        event.deathMessage(anonymousMessage);
        event.deathScreenMessageOverride(anonymousMessage);
    }

    @EventHandler
    public void onPlayerQuit(PlayerQuitEvent event) {
        lastPlayerHits.remove(event.getPlayer().getUniqueId());
    }

    private static Player resolvePlayerAttacker(Entity damager) {
        if (damager instanceof Player player) return player;
        if (damager instanceof Projectile projectile && projectile.getShooter() instanceof Player player) {
            return player;
        }
        return null;
    }

    private record LastPlayerHit(UUID attackerId, boolean invisible) {
    }
}
