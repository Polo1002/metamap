import exifr from 'exifr';
import fs from 'fs';

async function test() {
  const b = fs.readFileSync('test.mp4');
  try {
     const data = await exifr.parse(b, { gps: true, xmp: true });
     console.log(data);
  } catch (e) {
     console.log("Error", e);
  }
}
test();
