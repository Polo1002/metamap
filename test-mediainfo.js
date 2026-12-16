import MediaInfoFactory from 'mediainfo.js';
import fs from 'fs';

async function test() {
  const mediainfo = await MediaInfoFactory({ format: 'object' });
  const buffer = fs.readFileSync('test.mp4');
  
  const getSize = () => buffer.byteLength;
  const readChunk = (size, offset) => {
    return new Uint8Array(buffer.slice(offset, offset + size));
  };
  
  const result = await mediainfo.analyzeData(getSize, readChunk);
  console.log(result.media.track[0]);
  mediainfo.close();
}
test();
