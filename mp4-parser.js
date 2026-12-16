import fs from 'fs';

function readString(view, offset, len) {
  let s = '';
  for(let i=0; i<len; i++) s += String.fromCharCode(view.getUint8(offset + i));
  return s;
}

function parseMP4(buffer) {
  let offset = 0;
  const view = new DataView(buffer);
  
  function readBoxes(start, end) {
    let curr = start;
    while (curr < end) {
      if (curr + 8 > buffer.byteLength) break;
      let size = view.getUint32(curr);
      let type = readString(view, curr + 4, 4);
      if (size === 1) {
        size = Number(view.getBigUint64(curr + 8));
      } else if (size === 0) {
        size = end - curr;
      }
      
      console.log("Box:", type, "size:", size);
      
      if (['moov', 'trak', 'mdia', 'minf', 'stbl', 'udta', 'meta'].includes(type)) {
        let skip = 8;
        if (type === 'meta') skip = 12; // meta has 4 bytes version/flags
        readBoxes(curr + skip, curr + size);
      } else if (type === 'mvhd') {
        const version = view.getUint8(curr + 8);
        const cTime = version === 1 ? Number(view.getBigUint64(curr + 12)) : view.getUint32(curr + 12);
        console.log("Creation date:", new Date((cTime - 2082844800) * 1000));
      } else if (type === '\xA9xyz') { // Apple location
        const len = view.getUint16(curr + 8);
        const str = readString(view, curr + 10, len);
        console.log("Location:", str);
      }
      curr += size;
    }
  }
  readBoxes(0, buffer.byteLength);
}
parseMP4(new Uint8Array(fs.readFileSync('iphone.mov')).buffer);
