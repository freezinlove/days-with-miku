// The approved drawing is rigged as separate ink contours in a 1536 × 1024
// frame. Shape anchors stay under the hair ties and above the desk occluder.
const ink='#203951', aqua='#70cbd2', skin='#ffeadd';
const paths = new Map();
function draw(c, path, color, stroke=ink, width=7) {
  // Only immutable ink is cached. A moving contour lives for one frame.
  if (typeof path==='string') {
    if (!paths.has(path)) paths.set(path,new Path2D(path));
    path=paths.get(path);
  }
  if (color) { c.fillStyle=color; c.fill(path); }
  if (stroke) { c.strokeStyle=stroke; c.lineWidth=width; c.stroke(path); }
}

export function oval(c,x,y,w,h,fill,angle=0) {
  c.beginPath();
  c.ellipse(x,y,w,h,angle,0,Math.PI*2);
  c.fillStyle=fill;
  c.fill();
}

// The sloping desk cuts the left tail near y=610, the right near y=850.
// Bend the visible length, keeping the ties fixed. Shared tangents keep the
// two arcs of each silhouette smooth even when the tip reverses direction.
function leftTail(c,mid,tip) {
  const outer=new Path2D();
  outer.moveTo(505,167);
  outer.bezierCurveTo(420,12,165+.2*mid,136,104+mid,391);
  outer.bezierCurveTo(52+1.61*mid,586,147+1.65*tip-mid,642,47+1.25*tip,802);
  outer.quadraticCurveTo(-17,1025,110,1130);
  outer.lineTo(396,1110);
  outer.bezierCurveTo(328,928,519,827,470,605);
  outer.closePath();
  draw(c,outer,aqua);

  const shade=new Path2D();
  shade.moveTo(382,212);
  shade.bezierCurveTo(176+1.4*mid,443,302+1.35*tip-.45*mid,652,281+tip,779);
  shade.quadraticCurveTo(263,921,120,1055);
  shade.lineTo(375,1055);
  shade.quadraticCurveTo(536,609,407,184);
  draw(c,shade,'#55b5c2',null);
  const shadow=new Path2D();
  shadow.moveTo(343+.4*mid,394);
  shadow.quadraticCurveTo(296+mid,510,365+tip,772);
  shadow.lineTo(448,864);
  shadow.lineTo(497,523);
  draw(c,shadow,'#459eaf',null);
  const glint=.46*mid+.54*tip;
  oval(c,166+glint,550,19,10,'#fff',-.85);
  oval(c,187+glint,563,9,5,'#fff',-.85);
}

function rightTail(c,mid,tip) {
  const lower=.48*mid+.52*tip;
  const outer=new Path2D();
  outer.moveTo(1072,219);
  outer.bezierCurveTo(1251,138,1443+1.55*mid,394,1430+lower,673);
  outer.bezierCurveTo(1419+lower+.56*(lower-1.55*mid),829,1548+1.3*tip,861,1503+tip,1091);
  outer.lineTo(1122,1132);
  outer.quadraticCurveTo(960,876,1062,624);
  outer.closePath();
  draw(c,outer,aqua);

  const shade=new Path2D();
  shade.moveTo(1133,254);
  shade.bezierCurveTo(1367+1.55*mid,582,1069+tip,787,1417+tip,1098);
  shade.lineTo(1088,1079);
  shade.quadraticCurveTo(970,763,1110,464);
  draw(c,shade,'#55b5c2',null);
  const shadow=new Path2D();
  shadow.moveTo(1169+.32*mid,513);
  shadow.quadraticCurveTo(1150+lower,672,1071+tip,847);
  shadow.lineTo(1002,712);
  shadow.lineTo(1069,415);
  draw(c,shadow,'#449eae',null);
  const glint=.85*mid+.23*tip;
  oval(c,1320+glint,591,17,10,'#fff',1.2);
  oval(c,1348+glint,593,8,5,'#fff',1.2);
}

// The locks share their outer border with the cap. Move their bezier
// handles and the matching ink and shadow together, leaving the crown alone.
const crown=new Path2D('M390 317 Q330 284 312 206 Q378 233 434 207 C616 -70 1085 -8 1131 367');
const fringeShadow=new Path2D('M544 344 Q560 273 637 195 L627 245Z');
function locks(c,l,r) {
  const cap=new Path2D(crown);
  cap.quadraticCurveTo(1153,469,1107+.38*r,607);
  cap.lineTo(1085+.28*r,564);
  cap.lineTo(1073+.58*r,664);
  cap.lineTo(1040+.26*r,551);
  cap.quadraticCurveTo(1035+.62*r,651,990+r,805);
  cap.quadraticCurveTo(958+.8*r,739,969+.58*r,673);
  cap.lineTo(1009+.12*r,494);
  cap.quadraticCurveTo(949,392,882,318);
  cap.quadraticCurveTo(743,198,630,239);
  cap.bezierCurveTo(576,303,528,369,492+.13*l,446);
  cap.quadraticCurveTo(528+.48*l,607,506+l,751);
  cap.quadraticCurveTo(471+.78*l,665,463+.49*l,581);
  cap.lineTo(451+.54*l,618);
  cap.quadraticCurveTo(366+.15*l,481,390,317);
  cap.closePath();
  draw(c,cap,aqua);

  const shade=new Path2D();
  shade.moveTo(398+.19*l,482);
  shade.quadraticCurveTo(420+.38*l,562,451+.47*l,584);
  shade.quadraticCurveTo(458+.26*l,509,492+.13*l,446);
  shade.quadraticCurveTo(461+.32*l,542,482+.75*l,665);
  shade.lineTo(462+.45*l,568);
  shade.lineTo(451+.53*l,609);
  shade.quadraticCurveTo(411+.32*l,543,398+.19*l,482);
  shade.moveTo(978+.52*r,656);
  shade.quadraticCurveTo(1023+.32*r,570,1025+.17*r,515);
  shade.lineTo(1037+.26*r,551);
  shade.quadraticCurveTo(1031+.62*r,651,986+.94*r,775);
  shade.closePath();
  shade.moveTo(1110,395);
  shade.quadraticCurveTo(1135+.06*r,490,1094+.28*r,564);
  shade.lineTo(1105+.37*r,601);
  shade.quadraticCurveTo(1155,456,1110,395);
  draw(c,shade,'#439fae',null);

  const seams=new Path2D();
  seams.moveTo(388,321);
  seams.quadraticCurveTo(397,264,445,202);
  seams.moveTo(451+.54*l,613);
  seams.quadraticCurveTo(437+.4*l,571,495+.12*l,440);
  seams.moveTo(1040+.26*r,551);
  seams.lineTo(1009+.12*r,494);
  seams.moveTo(1084+.28*r,564);
  seams.quadraticCurveTo(1118,463,1108,396);
  draw(c,seams,null,ink,5);
}

export function backHair(c,p) {
  leftTail(c,p.left,p.leftTip);
  rightTail(c,p.right,p.rightTip);
  draw(c,'M365 261 C378 94 482 21 580 104 L415 315Z','#46536d');
  draw(c,'M404 274 Q408 123 520 77 L556 96 L442 270Z','#ee598e',null);
  draw(c,'M1008 193 C1134 27 1242 331 1147 402 L1084 267Z','#44516e');
  draw(c,'M1034 162 Q1131 206 1153 374 Q1173 344 1171 324 Q1156 201 1073 145Z','#ee598e',null);
  draw(c,'M432 374 C256 422 360 691 505 668 L938 720 C1172 794 1192 446 1079 481Z','#394662');
  draw(c,'M428 402 C319 460 393 627 489 654 L970 717 Q1128 736 1139 556 L1081 494Z','#455471',null);
}

export function face(c,p) {
  draw(c,'M480 365 Q449 562 508 651 C612 775 913 769 980 655 L1046 456 L856 168 L577 181Z',skin,'#253b51');
  // Both cheeks and both eyes follow the same head transform.
  oval(c,551,605,27+5*p.pat,19+2*p.pat,'#ffbeb9',.18);
  oval(c,925,650,27+5*p.pat,18+2*p.pat,'#ffbeb9',.18);
  draw(c,'M666 624 Q664 612 676 615 L797 628 Q805 629 799 643 C778 724 662 704 666 624Z','#fb9ba2','#673733',5);
  if (p.pat<=.46) {
    const open=1-1.75*p.pat;
    oval(c,593,523,26,63*open,'#643425',.13);
    oval(c,903,567,26,58*open,'#643425',.13);
  }
  draw(c,'M547 363 Q580 345 618 356 M894 412 Q934 405 964 429',null,'#5a3431',5);

  locks(c,p.lockL,p.lockR);
  draw(c,'M451 220 Q508 117 657 124 L917 226 L893 332 L834 302 L688 283 L630 240 L590 246Z',aqua,null);
  // Both roots stay closed as the tip and its narrow strip of shading sway.
  const f=p.fringe;
  const bang=new Path2D();
  bang.moveTo(630,239);
  bang.quadraticCurveTo(592+.28*f,444,816+f,609-.3*p.bob);
  bang.quadraticCurveTo(870+.38*f,449,882,318);
  const overlap=new Path2D(bang);
  overlap.quadraticCurveTo(750,192,630,239);
  c.fillStyle=aqua;
  c.fill(overlap);
  const shade=new Path2D(fringeShadow);
  shade.moveTo(837+.57*f,510);
  shade.quadraticCurveTo(875+.33*f,432,895,318);
  shade.lineTo(884,307);
  shade.closePath();
  draw(c,shade,'#469faf',null);
  c.lineWidth=6;
  c.strokeStyle=ink;
  c.stroke(bang);
  if (p.pat>.46) {
    // Mirror the chevrons about the open eyes' midpoint, above the moving fringe.
    c.save();
    c.translate(748,545);
    c.rotate(Math.atan2(44,310));
    draw(c,'M-190 -51 L-68 0 L-196 53 M190 -51 L68 0 L196 53',null,'#643425',17);
    c.restore();
  }
  for (const [x,y,r,w] of [[554,137,-.77,16],[571,157,-.77,8],[1027,267,.92,16],[1060,280,.92,8]])
    oval(c,x,y,w,w/2,'#fff',r);
}

// The face, hair and both sleeve roots share the same pivot and compression.
export function headTransform(p) {
  const press=.002*p.bob;
  return new DOMMatrix().translateSelf(39.55,-19).scaleSelf(.636)
    .translateSelf(745+14*p.x,665+10*p.y+p.bob).rotateSelf(p.tilt)
    .scaleSelf(1+.6*press,1-press).translateSelf(-745,-665);
}
