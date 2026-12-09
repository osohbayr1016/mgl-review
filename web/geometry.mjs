export function forward(x,y,w,h,r){switch(r){case 90:return [h-y,x];case 180:return [w-x,h-y];case 270:return [y,w-x];default:return [x,y];}}
export function inverse(x,y,w,h,r){switch(r){case 90:return [y,h-x];case 180:return [w-x,h-y];case 270:return [w-y,x];default:return [x,y];}}
export function dimensions(w,h,r){return r%180?[h,w]:[w,h];}
export function pageBounds(rect,w,h,r){const p=[[rect.left,rect.top],[rect.right,rect.top],[rect.left,rect.bottom],[rect.right,rect.bottom]].map(([x,y])=>inverse(x,y,w,h,r));return {left:Math.max(0,Math.min(...p.map(p=>p[0]))),right:Math.min(w,Math.max(...p.map(p=>p[0]))),top:Math.max(0,Math.min(...p.map(p=>p[1]))),bottom:Math.min(h,Math.max(...p.map(p=>p[1])))};}

// Distances use physical page axes, not normalized coordinate distance.
export function pageDistance(a,b,w,h){const d=Math.hypot((a.x-b.x)*w,(a.y-b.y)*h);if(!Number.isFinite(d)||d<=0)throw Error('Choose two distinct points');return d;}
export function calibratedDistance(a,b,w,h,factor){if(!Number.isFinite(factor)||factor<=0)throw Error('Calibrate the sheet first');return pageDistance(a,b,w,h)*factor;}
