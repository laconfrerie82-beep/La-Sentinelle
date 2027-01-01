const { Events } = require('discord.js');
const { getConfig, getUserData, saveUserData, getNiveau, getEmbed, buildEmbed } = require('../utils');
const carte = require('../carteMsg');

module.exports = {
  name: Events.MessageCreate,
  async execute(message) {
    if (message.author.bot || !message.guild) return;
    const config = getConfig(message.guild.id);
    if (!config.niveaux.actif) return;
    const now = Date.now();
    const userData = getUserData(message.guild.id, message.author.id);
    if (now - userData.lastMessage < config.niveaux.cooldownMessages * 1000) return;
    const ancienNiveau = getNiveau(userData.xp);
    userData.xp += config.niveaux.xpParMessage;
    userData.messages += 1;
    userData.lastMessage = now;
    const nouveauNiveau = getNiveau(userData.xp);
    saveUserData(message.guild.id, message.author.id, userData);
    if (nouveauNiveau > ancienNiveau && config.niveaux.salonAnnonceId) {
      const salon = message.guild.channels.cache.get(config.niveaux.salonAnnonceId);
      if (salon) {
        const embedConfig = getEmbed(message.guild.id, 'niveau');
        const vars = {
          userId: message.author.id,
          niveau: nouveauNiveau,
          avatarUrl: message.author.displayAvatarURL({ dynamic: true }),
          serveur: message.guild.name,
        };
        const body = carte.estCarte(embedConfig) ? carte.payload(embedConfig, vars) : null;
        if (body) await carte.envoyer(salon, body);
        else await salon.send({ embeds: [buildEmbed(embedConfig, vars)] });
      }
      const recompense = config.niveaux.recompenses.find(r => r.niveau === nouveauNiveau && r.roleId);
      if (recompense) {
        const role = message.guild.roles.cache.get(recompense.roleId);
        if (role) { try { await message.member.roles.add(role); } catch {} }
      }
    }
  },
};
