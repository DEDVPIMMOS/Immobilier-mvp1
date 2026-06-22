/**
 * snapss/ — Module de synchronisation CRM Snapss (lecture API → notre table prospects).
 */
const { getLeads } = require('./client');
const { syncLeads } = require('./sync');

module.exports = { getLeads, syncLeads };
