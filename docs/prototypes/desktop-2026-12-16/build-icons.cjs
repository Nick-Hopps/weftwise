const fs = require('node:fs');
const icons = require('lucide-react');
let words = fs
  .readdirSync('.')
  .filter((x) => x.endsWith('.jsx') && !x.startsWith('icons.'))
  .map((f) => fs.readFileSync(f, 'utf8'))
  .join(' ')
  .match(/\b[A-Z][a-zA-Z0-9]*\b/g);
let names = [...new Set(words.filter((k) => icons[k] && typeof icons[k] === 'object'))];
console.log('icons', names.length);
fs.writeFileSync('icons.generated.js', 'export {' + names.join(',') + "} from 'lucide-react'\n");
