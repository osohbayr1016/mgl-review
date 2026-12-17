import {encodeSheet} from './chatgpt-review.mjs';

self.onmessage = async ({data:{input,label,includePNG}})=>{
  try { self.postMessage({sheet:await encodeSheet(input,label,includePNG)}); }
  catch (error) { self.postMessage({error:error.message || 'Unable to encode this sheet.'}); }
};
