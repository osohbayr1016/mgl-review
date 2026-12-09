import test from 'node:test';import assert from 'node:assert/strict';import {forward,inverse,dimensions,pageBounds} from '../web/geometry.mjs';
for(const r of [0,90,180,270])test('rotation '+r,()=>{const w=812.5,h=600.25;for(const p of [[0,0],[w,h],[w*.22,h*.63]]){const q=inverse(...forward(...p,w,h,r),w,h,r);assert.ok(Math.abs(q[0]-p[0])<1e-9&&Math.abs(q[1]-p[1])<1e-9);}const [rw,rh]=dimensions(w,h,r);assert.deepEqual(pageBounds({left:0,top:0,right:rw,bottom:rh},w,h,r),{left:0,right:w,top:0,bottom:h});});

import {pageDistance, calibratedDistance} from '../web/geometry.mjs';
import assert2 from 'node:assert/strict';
test('calibrated distances account for non-square page dimensions',()=>{const a={x:.1,y:.1},b={x:.4,y:.5};const d=pageDistance(a,b,1000,500);assert2.ok(Math.abs(d-Math.hypot(300,200))<1e-9);assert2.ok(Math.abs(calibratedDistance(a,b,1000,500,3000/d)-3000)<1e-9);assert2.throws(()=>pageDistance(a,a,1000,500));assert2.throws(()=>calibratedDistance(a,b,1000,500,0));});
