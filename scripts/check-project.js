const { runChecks } = require('./project-validation');
const verify = require('./verify-project');
const audit = require('./audit-project');

if (!runChecks(verify, audit)) process.exitCode = 1;
