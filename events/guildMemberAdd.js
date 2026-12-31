const { Events } = require('discord.js');
const { getConfig } = require('../utils');
const { envoyerBienvenue } = require('../bienvenueMsg');

module.exports = {
  name: Events.GuildMemberAdd,
  async execute(member) {
    if (member.user.bot) return;
    const config = getConfig(member.guild.id);
    const reg = config.reglement || {};

    // Rôle temporaire « non validé » tant que le règlement n'est pas accepté
    if (reg.roleNonValideId && reg.messageId && !member.roles.cache.has(reg.roleAcceptationId)) {
      try { await member.roles.add(reg.roleNonValideId, 'Arrivée : règlement à valider'); }
      catch (err) { console.error('Rôle non validé impossible à donner:', err.message); }
    }

    // Bienvenue à l'arrivée, sauf si elle est réservée à l'après-validation
    if ((config.bienvenue.moment || 'arrivee') === 'arrivee') {
      try { await envoyerBienvenue(member); } catch (err) { console.error('Bienvenue impossible:', err.message); }
    }
  },
};
