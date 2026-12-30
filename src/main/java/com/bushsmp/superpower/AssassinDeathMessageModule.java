package com.bushsmp.superpower;

import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.format.NamedTextColor;
import org.bukkit.Bukkit;
import org.bukkit.Material;
import org.bukkit.entity.Entity;
import org.bukkit.entity.Player;
import org.bukkit.entity.Projectile;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.entity.EntityDamageByEntityEvent;
import org.bukkit.event.entity.PlayerDeathEvent;
import org.bukkit.event.player.PlayerQuitEvent;
import org.bukkit.inventory.ItemStack;

import java.util.HashMap;
import java.util.Map;
import java.util.UUID;

/**
 * Replaces death messages when the credited player attacker was invisible
 * when they last damaged the victim.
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

        ItemStack weapon = getWeaponAtHit(attacker, event.getDamager());
        lastPlayerHits.put(victim.getUniqueId(), new LastPlayerHit(
                attacker.getUniqueId(),
                attacker.isInvisible(),
                weapon.clone()
        ));
    }

    @EventHandler(priority = EventPriority.HIGHEST, ignoreCancelled = true)
    public void onPlayerDeath(PlayerDeathEvent event) {
        Player victim = event.getEntity();
        LastPlayerHit lastHit = lastPlayerHits.remove(victim.getUniqueId());
        Player killer = victim.getKiller();
        if (killer == null) return;

        boolean invisibleAtHit;
        ItemStack weapon;
        if (lastHit != null && lastHit.attackerId().equals(killer.getUniqueId())) {
            invisibleAtHit = lastHit.invisible();
            weapon = lastHit.weapon();
        } else {
            // Fallback for damage sources that Paper attributes to a player
            // but that are not represented by EntityDamageByEntityEvent.
            invisibleAtHit = killer.isInvisible();
            weapon = killer.getInventory().getItemInMainHand().clone();
        }

        if (!invisibleAtHit) return;

        Component weaponName = getWeaponName(weapon);
        Component anonymousMessage = victim.displayName()
                .append(Component.text(" was killed by an assassin using ", NamedTextColor.RED))
                .append(weaponName);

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

    private static ItemStack getWeaponAtHit(Player attacker, Entity damager) {
        ItemStack mainHand = attacker.getInventory().getItemInMainHand();
        if (damager instanceof Projectile) {
            if (isRangedWeapon(mainHand.getType())) return mainHand.clone();

            ItemStack offHand = attacker.getInventory().getItemInOffHand();
            if (isRangedWeapon(offHand.getType())) return offHand.clone();
        }
        return mainHand.clone();
    }

    private static boolean isRangedWeapon(Material material) {
        return material == Material.BOW
                || material == Material.CROSSBOW
                || material == Material.TRIDENT;
    }

    private static Component getWeaponName(ItemStack weapon) {
        if (weapon == null || weapon.getType().isAir()) {
            return Component.text("their fists", NamedTextColor.RED);
        }
        return Bukkit.getItemFactory().displayName(weapon);
    }

    private record LastPlayerHit(UUID attackerId, boolean invisible, ItemStack weapon) {
    }
}
