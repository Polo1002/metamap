import MediaInfoFactory from 'mediainfo.js';
import mediaInfoWasm from 'mediainfo.js/mediainfo.wasm?url';

export async function test() {
  const mediainfo = await MediaInfoFactory({ locateFile: () => mediaInfoWasm, format: 'object' });
  console.log(mediainfo);
}
