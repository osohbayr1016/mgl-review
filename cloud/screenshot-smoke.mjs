import assert from 'node:assert/strict';

// Run in the two existing synthetic conversations. Keep writes on the test origin.
export async function screenshotReply(sender,receiver,{work=false,caption='' }={}) {
  assert(['127.0.0.1','localhost'].includes(new URL(sender.url()).hostname));
  const parent=sender.locator(work?'#workDetail':'#detail');
  const field=parent.locator('.correction-compose textarea');
  const capture=parent.getByRole('button',{name:'Reply with Screenshot'});
  const preview=parent.locator('.reply-screenshot img');
  const dialog=sender.locator('.screenshot-selector');
  const saved=receiver.locator('#detail .correction-message .screenshot-preview img').last();
  const shots=[];
  sender.on('request',r=>{ if (r.url().endsWith('/screenshots')) shots.push(r); });
  await field.fill(caption);
  await capture.click();
  await dialog.waitFor();
  await sender.keyboard.press('Escape');
  await dialog.waitFor({state:'detached'});
  assert.equal(await preview.count(),0);
  const drag=async()=>{
    await capture.click();
    await dialog.waitFor();
    if(work)assert.equal(await parent.isVisible(),false);
    const mark=sender.locator('#overlay [data-issue]').first();
    await sender.locator('#tiles :is(img,canvas):visible').first().waitFor();
    const rect=await mark.boundingBox(), view=await sender.locator('#viewport').boundingBox();
    const x=rect.x+rect.width/2, y=rect.y+rect.height/2;
    assert(x>view.x && x<view.x+view.width && y>view.y && y<view.y+view.height);
    await sender.mouse.move(x+64,y+42);
    await sender.mouse.down();
    await sender.mouse.move(x-64,y-42,{steps:6});
    await dialog.locator('.screenshot-box').waitFor();
    await sender.mouse.up();
    await preview.waitFor({timeout:4000}).catch(async error=>{
      throw Error('No screenshot preview: '+await sender.locator('.screenshot-selector,.correction-feedback:visible').allTextContents(),{cause:error});
    });
    const info=await preview.evaluate(async img=>{
      await img.decode();
      const canvas=document.createElement('canvas');
      canvas.width=img.naturalWidth;
      canvas.height=img.naturalHeight;
      const ctx=canvas.getContext('2d');
      ctx.drawImage(img,0,0);
      const {data}=ctx.getImageData(0,0,canvas.width,canvas.height);
      let ink=0;
      for(let i=0;i<data.length;i+=4)if(Math.abs(data[i]-data[i+2])>90)ink++;
      const green=x=>{const [r,g,b]=ctx.getImageData(x,12,1,1).data;return g-r>100 && g-b>70;};
      return [canvas.width,canvas.height,ink,green(12),green(canvas.width-12)];
    });
    assert.deepEqual(info.slice(0,2),[256,168]);
    assert(info[2]>50,'published markup missing from screenshot');
    if(!work)assert.deepEqual(info.slice(3),[false,true],'rotated PDF crop should be white on the left and green on the right');
    assert.equal(await field.inputValue(),caption);
    if(process.env.MGL_SHOT_INSPECT)await sender.screenshot({path:process.env.MGL_SHOT_INSPECT+'-draft.png'});
  };
  await drag();
  await parent.getByRole('button',{name:'Remove screenshot'}).click();
  assert.equal(await preview.count(),0);
  assert.equal(await field.inputValue(),caption);
  await drag();
  assert.equal(shots.length,0);
  if(work){
    await parent.getByRole('button',{name:'Mark done'}).click();
    await parent.getByText(/Send the screenshot as a reply/).waitFor();
    await sender.route('**/screenshots',route=>route.fulfill({status:503,json:{detail:'Retry screenshot'}}),{times:1});
    await field.press('Enter');
    await parent.getByText('Retry screenshot').waitFor();
    assert.equal(await preview.count(),1);
  }
  const sent=sender.waitForResponse(r=>r.url().endsWith('/screenshots'));
  await field.press('Enter');
  const response=await sent;
  assert.equal(response.status(),200,await response.text());
  const item=await response.json(), message=item.comments.at(-1);
  assert.equal(message.text,caption);
  assert.equal(message.screenshot,item.attachments.at(-1).id);
  if(caption.includes('@'))assert.equal(message.mentions.length,1);
  await preview.waitFor({state:'detached'});
  await parent.locator('.correction-message .screenshot-preview img').last().evaluate(img=>img.decode());
  if(process.env.MGL_SHOT_INSPECT)await sender.screenshot({path:process.env.MGL_SHOT_INSPECT+'-sent.png'});
  await saved.waitFor();
  assert.equal(await saved.evaluate(async img=>{await img.decode();return img.naturalWidth;}),256);
  await saved.click();
  await receiver.locator('.screenshot-view img').waitFor();
  await receiver.keyboard.press('Escape');
  assert.equal(shots.length,work?2:1);
  console.log('PASS screenshot selection, preview, removal, send, live delivery and enlargement',work?'My work':'Corrections');
}
