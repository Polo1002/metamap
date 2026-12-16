import fs from 'fs';
import * as MP4Box from 'mp4box';

const mp4boxfile = MP4Box.createFile();

mp4boxfile.onReady = function (info) {
  console.log("Ready");
  // console.log(JSON.stringify(info, null, 2));
  
  if (info.moov && info.moov.meta) {
      console.log("Meta exists");
  }
};

const buffer = new Uint8Array(fs.readFileSync('apple.mov')).buffer;
buffer.fileStart = 0;
mp4boxfile.appendBuffer(buffer);
mp4boxfile.flush();
