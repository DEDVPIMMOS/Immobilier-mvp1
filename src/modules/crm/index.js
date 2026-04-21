// CRM routes are mounted individually in routes/index.js
// This file exports for programmatic access if needed
module.exports = {
  acquereurs: require('./acquereurs'),
  biens: require('./biens'),
  dossiersAb: require('./dossiers-ab'),
  actions: require('./actions'),
  matchmaker: require('./matchmaker'),
  preferences: require('./preferences'),
};
