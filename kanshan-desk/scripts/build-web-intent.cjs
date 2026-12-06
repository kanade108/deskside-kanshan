const fs = require('node:fs');
const path = require('node:path');

// Keep this allowlist limited to local, platform-independent journal rules.
// Each module is parsed as normal JavaScript. No eval or Node API is exposed.
function browserIntent() {
  const names = ['calendar','appointment-time','intent','manual-checkin','checkin-claims','persona','task-command','task-report','checkin-target','day-agenda'];
  const sources = names.map(name => {
    const body = fs.readFileSync(path.join(__dirname, '../src', name + '.cjs'), 'utf8');
    return JSON.stringify('./' + name + '.cjs') + ':function(module,require){\n' + body + '\n}';
  });
  return [
    '(() => {',
    'const factories={' + sources.join(',\n') + '};',
    'const cache=new Map();',
    'function load(name){',
    "  if(name==='./vision.cjs')return {complete:opts=>window.webCompanion.ask(opts.messages,{signal:opts.signal,purpose:opts.purpose})};",
    '  if(!cache.has(name)){const module={exports:{}};cache.set(name,module);factories[name](module,load);}',
    '  return cache.get(name).exports;',
    '}',
    'window.KIntent=Object.assign({},...Object.keys(factories).map(load));',
    '})();','',
  ].join('\n');
}
module.exports = {browserIntent};
