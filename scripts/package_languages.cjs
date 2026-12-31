const fs = require('node:fs');
const path = require('node:path');

const source = path.join(__dirname, '../data/catalog/built/languages.bin');
const target = path.join(__dirname, '../client/dist/assets/languages-20261210.bin');
if (fs.existsSync(source)) {
  const size = fs.statSync(source).size;
  if (!size || size % 14) throw new Error('Índice de idiomas incompleto.');
  fs.copyFileSync(source, target);
  console.log('Idiomas incluidos para %d grabaciones.', size / 14);
} else {
  console.warn('Web sin índice de idiomas. Para generarlo, ejecuta python -m scripts.build_languages --extract-missing');
}
