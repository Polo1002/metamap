import fs from 'fs';
import * as MP4Box from 'mp4box';

function getMediaInfo(fileBuffer) {
    return new Promise((resolve) => {
        const mp4boxfile = MP4Box.createFile();
        
        mp4boxfile.onReady = function(info) {
          resolve(info);
        };
        
        mp4boxfile.onError = function(e) {
          resolve(null);
        }
        
        const buffer = new Uint8Array(fileBuffer).buffer;
        buffer.fileStart = 0;
        mp4boxfile.appendBuffer(buffer);
        mp4boxfile.flush();
    });
}

function parseLocation(info) {
   // location is sometimes in tags
   console.log("Tags:", info.tags);
}

const b = fs.readFileSync('test.mp4');
getMediaInfo(b).then(i => {
  parseLocation(i);
  console.log("moov meta:", i.moov?.meta);
});
