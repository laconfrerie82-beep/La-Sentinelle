const { Events } = require('discord.js');
const { traiterMembre } = require('../tags');

module.exports = {
  name: Events.GuildMemberAdd,
  async execute(member) { await traiterMembre(null, member); },
};
