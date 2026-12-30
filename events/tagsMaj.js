const { Events } = require('discord.js');
const { traiterMembre } = require('../tags');

module.exports = {
  name: Events.GuildMemberUpdate,
  async execute(ancien, membre) { await traiterMembre(ancien, membre); },
};
