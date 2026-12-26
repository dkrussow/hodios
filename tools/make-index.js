// node tools/make-index.js  -> data/elev/index.json (name, bbox, points) for every stored highway
const fs = require('fs'), dir = __dirname + '/../data/elev/';
const idx = fs.readdirSync(dir).filter(f => f.endsWith('.json') && f !== 'index.json')
  .map(f => { const j = JSON.parse(fs.readFileSync(dir + f)); return {name:j.name, bbox:j.bbox, n:j.n}; });
fs.writeFileSync(dir + 'index.json', JSON.stringify(idx));
console.log(idx.length, 'highways,', idx.reduce((a, b) => a + b.n, 0), 'points');
