import fs from 'fs';
const b = fs.readFileSync('iphone.mov');
const str = b.toString('ascii');
console.log(str.includes('ISO6709'));
console.log(str.includes('xyz'));
