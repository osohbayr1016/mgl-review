"""Local synthetic browser test; requires playwright and Chromium."""
import json, os, socket, subprocess, sys, tempfile, time, urllib.request, shutil
from pathlib import Path
from urllib.parse import urljoin
from playwright.sync_api import sync_playwright
from reportlab.pdfgen import canvas

def main():
    with tempfile.TemporaryDirectory() as d:
        root=Path(d);accounts={'ceo':{'role':'reviewer','token':'ceo-local-test-secret-1234'},'architect':{'role':'employee','name':'Бат Өсөхбаяр','token':'architect-local-test-secret-1234'}};config=root/'accounts.json';config.write_text(json.dumps(accounts))
        for name in ('original','corrected'):
            c=canvas.Canvas(str(root/(name+'.pdf')),pagesize=(600,400));c.drawString(100,100,name);c.rect(100,120,200,80);c.save()
        with socket.socket() as s:s.bind(('127.0.0.1',0));port=s.getsockname()[1]
        url=f'http://127.0.0.1:{port}';env=dict(os.environ,MGL_REVIEW_ACCOUNTS=str(config),MGL_REVIEW_DATA=str(root/'data'))
        proc=subprocess.Popen([sys.executable,'-m','uvicorn','review.app:factory','--factory','--host','127.0.0.1','--port',str(port)],env=env,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
        try:
            for _ in range(60):
                try:urllib.request.urlopen(url,timeout=.5);break
                except Exception:time.sleep(.1)
            with sync_playwright() as p:
                browser=p.chromium.launch(executable_path=os.environ.get('CHROMIUM_PATH') or shutil.which('chromium'),args=['--no-sandbox']);page=browser.new_page(viewport={'width':1440,'height':900});errors=[];page.on('pageerror',lambda e:errors.append(str(e)))
                def login(actor):
                    page.goto(url);page.locator('#account').fill(actor);page.locator('#token').fill(accounts[actor]['token']);page.get_by_role('button',name='Sign in',exact=True).click();page.locator('#app').wait_for(state='visible')
                login('ceo')
                page.locator('#catalogUpload').click()
                page.locator('#title').fill('A-101')
                page.locator('#members input').check()
                page.locator('#pdf').set_input_files(root/'original.pdf')
                page.get_by_role('button',name='Upload and prepare').click()
                page.locator('#pageList button').first.wait_for()
                page.locator('#tiles img').first.wait_for(state='visible')
                page.locator('#moreTools').click()
                page.get_by_role('button',name='Arrow',exact=True).click()
                box=page.locator('#overlay').bounding_box()
                page.mouse.move(box['x']+box['width']*.25,box['y']+box['height']*.3)
                page.mouse.down()
                page.mouse.move(box['x']+box['width']*.5,box['y']+box['height']*.4,steps=5)
                page.mouse.up()
                page.locator('#instruction').fill('Move door 3000 mm')
                page.get_by_role('button',name='Add people',exact=True).click()
                search=page.get_by_role('combobox',name='Search people')
                suggestion=page.locator('#assigneeSuggestions').get_by_role('option',name='Өсөхбаяр Б.',exact=True)
                search.fill('Өсөх')
                suggestion.wait_for()
                search.fill('osokhbayar')
                suggestion.click()
                assert page.locator('#assigneeValue').inner_text()=='Өсөхбаяр Б.'
                page.locator('#assignSubmit').click()
                page.locator('#detail h3').first.wait_for()
                assert page.locator('#detail h3').first.inner_text()=='Move door 3000 mm'
                page.locator('#accountMenu').click()
                page.locator('#logout').click()
                page.locator('#login').wait_for()
                login('architect')
                page.locator('#myWork').click()
                page.locator('#workItems button').first.click()
                page.get_by_role('button',name='Start work').click()
                page.get_by_role('button',name='Show on drawing').click()
                page.get_by_role('button',name='Upload & submit',exact=True).click()
                page.locator('#pdf').set_input_files(root/'corrected.pdf')
                page.get_by_role('button',name='Upload & submit for approval').click()
                page.locator('#detail .correction-status[data-status="pending_approval"]').wait_for()
                page.locator('#revisionCheck [data-close]').click()
                page.locator('#accountMenu').click()
                page.locator('#logout').click()
                page.locator('#login').wait_for()
                login('ceo')
                page.locator('#myWork').click()
                page.locator('#workItems button').first.click()
                page.get_by_role('button',name='Show on drawing').click()
                page.get_by_role('button',name='Compare correction').click()
                page.wait_for_function("() => document.querySelector('#compareMessage').textContent === 'Preview ready'")
                page.locator('#compareDialog [data-close]').click()
                assert page.request.get(urljoin(url, page.locator('#export').get_attribute('href'))).ok
                page.get_by_role('button',name='Approve',exact=True).click()
                page.locator('#detail .correction-status[data-status="approved"]').wait_for()
                assert not errors,errors
                print('Chromium: upload → draw arrow → assign → notification → correction upload → submit → CEO approve PASS')
                browser.close()
        finally:proc.terminate();proc.wait(timeout=10)
if __name__=='__main__':main()
