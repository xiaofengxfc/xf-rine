'use strict';

function readEnvNumber(text, name) {
  const match = new RegExp('^[ \\t]*' + name + '[ \\t]*=[ \\t]*(\\d+)', 'm').exec(text);
  return match ? Number(match[1]) : 0;
}

function setEnvLine(text, name, value) {
  const line = name + '=' + value;
  const pattern = new RegExp('^[ \\t]*' + name + '[ \\t]*=.*$', 'm');
  return pattern.test(text)
    ? text.replace(pattern, line)
    : text.replace(/\s*$/, '') + (text.trim() ? '\n' : '') + line + '\n';
}

module.exports = { readEnvNumber, setEnvLine };
