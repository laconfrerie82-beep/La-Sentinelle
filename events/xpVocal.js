const { Events, EmbedBuilder } = require('discord.js');
const { getConfig, getUserData, saveUserData, getNiveau } = require('../utils');

// L'XP vocal est crédité CHAQUE MINUTE pour les membres présents en vocal
// (plus besoin d'attendre qu'ils quittent le salon, et ça survit aux redémarrages du bot).
async function tick(client) {
  for (const guild of client.guilds.cache.values()) {
    let config;
    try { config = getConfig(guild.id); } catch { continue; }
    if (!config?.niveaux?.actif) continue;
    const xpMin = Number(config.niveaux.xpParMinuteVocal) || 0;
    if (xpMin <= 0) continue;
    for (const vs of guild.voiceStates.cache.values()) {
      if (!vs.channelId || !vs.member || vs.member.user.bot) continue;
      if (vs.channelId === guild.afkChannelId) continue; // pas d'XP dans le salon AFK
      try {
        const userData = getUserData(guild.id, vs.id);
        const ancien = getNiveau(userData.xp);
        userData.xp += xpMin;
        userData.vocal += 1;
        saveUserData(guild.id, vs.id, userData);
        const nouveau = getNiveau(userData.xp);
        if (nouveau > ancien) {
          if (config.niveaux.salonAnnonceId) {
            const salon = guild.channels.cache.get(config.niveaux.salonAnnonceId);
            if (salon) {
              const embed = new EmbedBuilder().setTitle('🎉 Niveau supérieur !')
                .setDescription(`<@${vs.id}> passe au niveau **${nouveau}** grâce au vocal !`)
                .setColor(0x5865f2).setTimestamp();
              await salon.send({ embeds: [embed] }).catch(() => {});
            }
          }
          // rôles par niveau
          for (const r of (config.niveaux.recompenses || [])) {
            if (r.niveau > ancien && r.niveau <= nouveau) await vs.member.roles.add(r.roleId).catch(() => {});
          }
        }
      } catch (err) { console.error('[xp vocal]', err.message); }
    }
  }
}

module.exports = {
  name: Events.ClientReady,
  once: true,
  execute(client) {
    setInterval(() => tick(client).catch(() => {}), 60 * 1000);
    console.log('🎙️ XP vocal actif (crédité chaque minute)');
  },
  tick,
};
