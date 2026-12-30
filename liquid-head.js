(() => {
'use strict';
const vs=`#version 300 es
in vec2 p; out vec2 uv; void main(){uv=p*.5+.5;gl_Position=vec4(p,0.,1.);}`;
const fs=`#version 300 es
precision highp float; in vec2 uv; out vec4 color;
uniform vec2 res,look; uniform float time,morph,mouth; uniform sampler2D tileTex; uniform float hasTex;
float ell(vec3 p,vec3 r){float k=length(p/r),h=length(p/(r*r));return k*(k-1.)/max(h,.0001);}
float sm(float a,float b,float k){float h=max(k-abs(a-b),0.)/k;return min(a,b)-h*h*k*.25;}
float map(vec3 p){
p.z+=sin(p.y*8.+time*2.)*.008+sin(p.x*11.-time)*.006;
float d=ell(p-vec3(0.,.04,0.),vec3(.68,.87,.49));
d=sm(d,ell(p-vec3(0.,-.48-mouth*.055,.05),vec3(.52,.48,.47)),.22);
d=sm(d,ell(p-vec3(-.66,-.02,0.),vec3(.16,.28,.2)),.1);
d=sm(d,ell(p-vec3(.66,-.02,0.),vec3(.16,.28,.2)),.1);
d=sm(d,ell(p-vec3(0.,-.02,.43),vec3(.11,.29,.16)),.07);
d=sm(d,ell(p-vec3(0.,-.22,.51),vec3(.19,.12,.17)),.08);
d=sm(d,ell(p-vec3(0.,-.62,.36),vec3(.3,.13,.17)),.08);
return d;}
vec3 norm(vec3 p){vec2 e=vec2(.0015,0.);return normalize(vec3(map(p+e.xyy)-map(p-e.xyy),map(p+e.yxy)-map(p-e.yxy),map(p+e.yyx)-map(p-e.yyx)));}
void main(){
vec2 q=(uv-.5)*vec2(res.x/res.y,1.);
float a=look.x*.48,b=-look.y*.3; mat2 ry=mat2(cos(a),-sin(a),sin(a),cos(a)),rx=mat2(cos(b),-sin(b),sin(b),cos(b));
vec3 ro=vec3(0.,0.,3.),rd=normalize(vec3(q*1.72,-2.35));ro.xz=ry*ro.xz;rd.xz=ry*rd.xz;ro.yz=rx*ro.yz;rd.yz=rx*rd.yz;
float t=0.,d=0.;vec3 p;for(int i=0;i<72;i++){p=ro+rd*t;d=map(p);if(d<.002||t>5.)break;t+=d*.82;}
if(t>5.||d>.012){color=vec4(0.);return;}
vec3 n=norm(p),v=normalize(ro-p),r=reflect(-v,n);
float bands=sin(r.y*17.+r.x*8.+time*.65),env=mix(.15,.95,smoothstep(-.8,.85,bands));
float spec=pow(max(dot(reflect(-normalize(vec3(-.5,.8,1.4)),n),v),0.),34.);
vec3 metal=vec3(.39,.47,.55)*(.42+env*.9)+vec3(.75,.85,.98)*spec*1.8;
metal+=vec3(.18,.34,.5)*pow(1.-max(dot(n,v),0.),3.)*.9;
float eye=min(ell(p-vec3(-.255,.16,.405),vec3(.105,.058,.045)),ell(p-vec3(.255,.16,.405),vec3(.105,.058,.045)));
metal=mix(metal,vec3(.008,.012,.02),1.-smoothstep(-.012,.025,eye));
// Textura исходной плитки оборачивается на лицевую поверхность головы.
vec2 faceUv=vec2(p.x/.98+.5, .5-p.y/1.65);
vec3 sourceTex=texture(tileTex,clamp(faceUv,vec2(.002),vec2(.998))).rgb;
metal=mix(metal,sourceTex,hasTex*.78);
// Рот раскрывается от реального аудиосигнала; нижняя челюсть также слегка опускается.
float mouthShape=ell(p-vec3(0.,-.345-mouth*.075,.505),vec3(.235,.018+mouth*.105,.045));
float mouthInside=1.0-smoothstep(-.012,.018,mouthShape);
metal=mix(metal,vec3(.012,.009,.012),mouthInside*.96);
float lipLine=exp(-abs(p.y+.335+mouth*.07)*85.0)*smoothstep(.26,.12,abs(p.x));
metal+=vec3(.65,.72,.78)*lipLine*.22;
float halo=exp(-max(d,0.)*18.)*.2;
color=vec4(metal+vec3(.3,.52,.7)*halo,smoothstep(0.,.22,morph)*(1.0-smoothstep(0.0,.12,abs(d))));
}`;
let canvas,gl,program,loc={},active=null,raf=0,m=0,target=0,lx=0,ly=0,tx=0,ty=0,texture=null,hasTexture=0;
function init(){if(canvas)return !!gl;canvas=document.createElement('canvas');canvas.className='liquid-head-canvas';canvas.setAttribute('aria-hidden','true');gl=canvas.getContext('webgl2',{alpha:true,antialias:true});if(!gl)return false;
function sh(type,src){let s=gl.createShader(type);gl.shaderSource(s,src);gl.compileShader(s);if(!gl.getShaderParameter(s,gl.COMPILE_STATUS)){console.warn(gl.getShaderInfoLog(s));return null;}return s;}
let v=sh(gl.VERTEX_SHADER,vs),f=sh(gl.FRAGMENT_SHADER,fs);if(!v||!f)return false;program=gl.createProgram();gl.attachShader(program,v);gl.attachShader(program,f);gl.linkProgram(program);if(!gl.getProgramParameter(program,gl.LINK_STATUS))return false;
gl.useProgram(program);let b=gl.createBuffer();gl.bindBuffer(gl.ARRAY_BUFFER,b);gl.bufferData(gl.ARRAY_BUFFER,new Float32Array([-1,-1,1,-1,-1,1,-1,1,1,-1,1,1]),gl.STATIC_DRAW);let p=gl.getAttribLocation(program,'p');gl.enableVertexAttribArray(p);gl.vertexAttribPointer(p,2,gl.FLOAT,false,0,0);
['res','look','time','morph','mouth','tileTex','hasTex'].forEach(k=>loc[k]=gl.getUniformLocation(program,k));texture=gl.createTexture();gl.activeTexture(gl.TEXTURE0);gl.bindTexture(gl.TEXTURE_2D,texture);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.LINEAR);gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,1,1,0,gl.RGBA,gl.UNSIGNED_BYTE,new Uint8Array([95,105,118,255]));gl.uniform1i(loc.tileTex,0);gl.enable(gl.BLEND);gl.blendFunc(gl.SRC_ALPHA,gl.ONE_MINUS_SRC_ALPHA);return true;}
function frame(now){raf=0;if(!gl||!canvas)return;m+=(target-m)*.13;lx+=(tx-lx)*.12;ly+=(ty-ly)*.12;
let r=canvas.getBoundingClientRect(),dpr=Math.min(devicePixelRatio||1,1.5),w=Math.max(1,Math.round(r.width*dpr)),h=Math.max(1,Math.round(r.height*dpr));if(canvas.width!==w||canvas.height!==h){canvas.width=w;canvas.height=h;gl.viewport(0,0,w,h);}
gl.useProgram(program);gl.uniform2f(loc.res,w,h);gl.uniform2f(loc.look,lx,ly);gl.uniform1f(loc.time,now*.001);gl.uniform1f(loc.morph,m);gl.uniform1f(loc.mouth,Math.max(0,Math.min(1,window.__gmtMouthLevel||0)));gl.uniform1f(loc.hasTex,hasTexture);gl.activeTexture(gl.TEXTURE0);gl.bindTexture(gl.TEXTURE_2D,texture);gl.clearColor(0,0,0,0);gl.clear(gl.COLOR_BUFFER_BIT);gl.drawArrays(gl.TRIANGLES,0,6);
if(target>.001||m>.004)raf=requestAnimationFrame(frame);else{canvas.remove();active=null;hasTexture=0;}}
function run(){if(!raf)raf=requestAnimationFrame(frame);}
document.addEventListener('liquid-head-enter',e=>{
let detail=e.detail,el=detail&&detail.icon,img=detail&&detail.image;
if(!el||!init())return;
if(active&&active!==el)canvas.remove();
active=el;el.appendChild(canvas);hasTexture=0;
if(img&&img.complete&&img.naturalWidth){
try{gl.activeTexture(gl.TEXTURE0);gl.bindTexture(gl.TEXTURE_2D,texture);gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL,true);gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,gl.RGBA,gl.UNSIGNED_BYTE,img);hasTexture=1;}
catch(err){console.warn('Tile image cannot be used as WebGL texture:',err);}
}
target=1;run();
});
document.addEventListener('liquid-head-move',e=>{if(!active)return;tx=(e.detail.x-.5)*2;ty=(e.detail.y-.5)*2;});
document.addEventListener('liquid-head-leave',()=>{target=0;tx=0;ty=0;run();});
})();