const { Events } = require('discord.js');
const { getConfig, getEmbed, buildEmbed } = require('../utils');
const carte = require('../carteMsg');

module.exports = {
  name: Events.MessageCreate,
  async execute(message) {
    if (message.author.bot || !message.guild) return;
    const config = getConfig(message.guild.id);
    const am = config.automod;
    if (!am.actif) return;
    const contenu = message.content.toLowerCase();
    const motTrouve = am.motsInterdits.find(mot => contenu.includes(mot.toLowerCase()));
    if (!motTrouve) return;
    if (am.supprimerAuto) { try { await message.delete(); } catch {} }
    if (am.avertirMembre) {
      try { await message.author.send(`⚠️ Ton message sur **${message.guild.name}** a été supprimé car il contenait un mot interdit.`); } catch {}
    }
    if (am.salonLogsId) {
      const salonLogs = message.guild.channels.cache.get(am.salonLogsId);
      if (salonLogs) {
        const embedConfig = getEmbed(message.guild.id, 'automod');
        const vars = {
          userId: message.author.id,
          salonId: message.channel.id,
          mot: motTrouve,
          serveur: message.guild.name,
        };
        const body = carte.estCarte(embedConfig) ? carte.payload(embedConfig, vars) : null;
        if (body) await carte.envoyer(salonLogs, body);
        else await salonLogs.send({ embeds: [buildEmbed(embedConfig, vars)] });
      }
    }
  },
};
