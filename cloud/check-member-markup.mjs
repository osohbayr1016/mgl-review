import assert from 'node:assert/strict';

// Two independent authenticated pages on the same drawing and sheet.
export async function checkMemberMarkup(member, owner) {
  const save=member.locator('#assignSubmit');
  await member.locator('#moreTools').click();
  await member.locator('#toolCatalog').waitFor({timeout:6000});
  assert.equal(await member.locator('#markupAvailability').isVisible(),false);
  assert.equal(await member.locator('#toolGroups [data-tool]:enabled,#toolGroups [data-shortcut]:enabled').count(),36);
  assert.equal(await member.locator('#toolGroups [data-shortcut=emoji]').isVisible(),true);
  await member.locator('[data-tool=pin]').click();
  const box=await member.locator('#overlay').boundingBox();
  await member.mouse.click(box.x+box.width*.33,box.y+box.height*.4);
  await save.waitFor({timeout:6000});
  assert.equal(await save.textContent(),'Save markup');
  // This drawing has only the owner and the author. Add people lists no eligible targets.
  assert(await member.getByRole('button',{name:'Add people'}).isVisible());
  assert(await member.locator('#assignee').isDisabled());
  assert.equal(await member.locator('#assigneeValue').textContent(),'No eligible people on this drawing');
  for(const id of ['priority','due']) assert.equal(await member.locator('#'+id).isVisible(),false);
  const response=member.waitForResponse(r=>r.request().method()==='POST'&&r.url().endsWith('/markups'),{timeout:6000});
  await save.click();
  const result=await response;
  assert.equal(result.status(),200,await result.text());
  const {id}=await result.json();
  const mark='#overlay [data-issue="'+id+'"]';
  await owner.locator(mark).waitFor({timeout:15000});
  await member.reload();
  await member.locator('[data-tool="select"]').click();
  await member.locator(mark+' circle').first().click();
  await member.locator('#detail').getByRole('button',{name:'Edit markup'}).click();
  await member.locator('#instruction').fill('Member note');
  await save.click();
  await owner.locator('#issueList').getByText('Member note',{exact:true}).waitFor({state:'attached',timeout:15000});
  await owner.locator('[data-tool="select"]').click();
  await owner.locator(mark+' circle').first().click();
  await owner.locator('#detail h3').filter({hasText:'Member note'}).waitFor();
  assert.equal(await owner.locator('#detail').getByRole('button',{name:'Edit markup'}).count(),0);
  assert.equal(await owner.locator('#detail .markup-delete-button').count(),0);
  await member.locator('#detail .markup-delete-button').click();
  await member.locator('#deleteMarkupDialog [type=submit]').click();
  await owner.locator(mark).waitFor({state:'detached',timeout:15000});
  console.log('PASS member tools, save without assignment, reload, author edit/delete and live owner view');
}
