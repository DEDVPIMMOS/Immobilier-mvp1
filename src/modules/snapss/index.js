/**
 * snapss/ — Module Snapss : sync CRM (lecture API → prospects) + matching call↔prospect.
 */
const { getLeads } = require('./client');
const { syncLeads } = require('./sync');
const { matchProspect, buildConfirmationMessage, summaryLine, linkCallToProspect } = require('./matching');

module.exports = { getLeads, syncLeads, matchProspect, buildConfirmationMessage, summaryLine, linkCallToProspect };
