const { Events } = require('discord.js');
const { getConfig } = require('../utils');
const { accorderAcces } = require('../reglementFlux');

module.exports = {
  name: Events.MessageReactionAdd,
  async execute(reaction, user) {
    if (user.bot) return;
    if (reaction.partial) { try { await reaction.fetch(); } catch { return; } }
    if (!reaction.message.guild) return;
    const config = getConfig(reaction.message.guild.id);
    const reg = config.reglement;
    if ((reg.mode || 'reaction') !== 'reaction') return; // en mode bouton, la réaction ne donne plus accès
    if (!reg.messageId || !reg.roleAcceptationId) return;
    if (reaction.message.id !== reg.messageId) return;
    if (reaction.emoji.name !== reg.emoji) return;
    const member = await reaction.message.guild.members.fetch(user.id).catch(() => null);
    if (!member) return;
    await accorderAcces(member);
  },
};
