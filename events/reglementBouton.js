const { Events } = require('discord.js');
const { traiter } = require('../reglementFlux');

module.exports = {
  name: Events.InteractionCreate,
  async execute(interaction) {
    if (!interaction.isButton() && !interaction.isModalSubmit()) return;
    try { await traiter(interaction); }
    catch (err) {
      console.error('Erreur validation règlement:', err);
      const msg = { content: '❌ Une erreur est survenue. Préviens un modérateur.', ephemeral: true };
      try { if (interaction.replied || interaction.deferred) await interaction.followUp(msg); else await interaction.reply(msg); } catch { /* rien */ }
    }
  },
};
