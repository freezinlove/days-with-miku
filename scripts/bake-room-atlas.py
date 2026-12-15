"""Paint Goo colours onto object-space planar UV islands, using depth-tested offline samples."""
import json
import sys
from pathlib import Path
import numpy as np
from numba import njit
from PIL import Image
from scipy.ndimage import distance_transform_edt

work, out = map(Path, sys.argv[1:])
out.mkdir(parents=True, exist_ok=True)
data = np.load(work/"geometry.npz")
verts, faces, owners, materials = (data[k] for k in ("vertices","faces","objects","materials"))
objs = json.loads((work/"objects.json").read_text("utf8"))
views = json.loads((work/"views.json").read_text("utf8"))
samples = np.array([np.asarray(Image.open(work/(v["name"]+".png")).convert("RGB")) for v in views])
chair_samples = np.array([np.asarray(Image.open(work/(v["name"].replace("props-", "chair-shadow-")+".png")).convert("RGB"))
                          for v in views if v["moving"]])
matrices = np.array([v["matrix"] for v in views])
group = np.array([int(o["group"]!="static") for o in objs])
moving = np.array([v["moving"] for v in views])
warm = np.array([v["warm"] for v in views])
detail = np.array([bool(v.get("object_prefix")) for v in views])
height,width = samples.shape[1:3]
page_size = 2048
outside=np.array([any(c.startswith(("城区 ·","天空 ·")) for c in o["collections"]) for o in objs])
translucent = np.array(["translucent" in o for o in objs])

@njit
def depth_buffer(v, f, ids, active, matrix, w, h):
    # Reciprocal clip W is affine in screen space, including on tilted surfaces.
    zbuf=np.zeros((h,w),np.float32)
    idbuf=np.full((h,w),-1,np.int32)
    pts=np.empty((len(v),3))
    for i in range(len(v)):
        x,y,z=v[i]
        p=matrix@np.array([x,y,z,1.])
        if p[3]<=.008:
            pts[i]=(-1e6,-1e6,-1.)
        else:
            pts[i]=((p[0]/p[3]+1)*w*.5-.5,(1-p[1]/p[3])*h*.5-.5,1/p[3])
    for i in range(len(f)):
        if not active[ids[i]]: continue
        a,b,c=pts[f[i,0]],pts[f[i,1]],pts[f[i,2]]
        if min(a[2],b[2],c[2])<=0: continue
        det=(b[0]-a[0])*(c[1]-a[1])-(b[1]-a[1])*(c[0]-a[0])
        if abs(det)<1e-9:continue
        x0=max(0,int(np.ceil(min(a[0],b[0],c[0]))))
        x1=min(w-1,int(np.floor(max(a[0],b[0],c[0]))))
        y0=max(0,int(np.ceil(min(a[1],b[1],c[1]))))
        y1=min(h-1,int(np.floor(max(a[1],b[1],c[1]))))
        for y in range(y0,y1+1):
            for x in range(x0,x1+1):
                u=((x-a[0])*(c[1]-a[1])-(y-a[1])*(c[0]-a[0]))/det
                v1=((b[0]-a[0])*(y-a[1])-(b[1]-a[1])*(x-a[0]))/det
                if u<0 or v1<0 or u+v1>1:continue
                depth=a[2]+u*(b[2]-a[2])+v1*(c[2]-a[2])
                if depth>zbuf[y,x]:
                    zbuf[y,x]=depth;idbuf[y,x]=ids[i]
    return zbuf,idbuf

depths=[];vis=[]
for k,m in enumerate(matrices):
    active = ((group == 0) | moving[k]) & ~translucent
    excluded = tuple(views[k].get("excluded_prefixes", ()))
    if excluded:
        active &= np.array([not o["name"].startswith(excluded) for o in objs])
    d,i=depth_buffer(verts,faces,owners,active,m,width,height)
    prefix = views[k].get("object_prefix")
    if prefix:
        prefixes = (prefix,) if isinstance(prefix, str) else tuple(prefix)
        eligible = np.array([o["name"].startswith(prefixes) for o in objs])
        visible = i >= 0
        i[visible & ~eligible[i]] = -1
    depths.append(d);vis.append(i)
depths=np.array(depths);vis=np.array(vis)
del d,i
# Visible source areas determine chart resolution. Small distant props share the atlas.
projected=np.zeros(len(objs),np.int64)
for i in vis:
    projected=np.maximum(projected,np.bincount(i[i>=0],minlength=len(objs)))
tri=verts[faces]
normal=np.cross(tri[:,1]-tri[:,0],tri[:,2]-tri[:,0])
area=np.linalg.norm(normal,axis=1)
normal/=np.maximum(area[:,None],1e-14)
axis=np.argmax(np.abs(normal),axis=1)
axis_sign=axis*2+(normal[np.arange(len(axis)),axis]<0)
charts=[]
for oid in range(len(objs)):
    if outside[oid] or translucent[oid]:continue
    fi=np.flatnonzero(owners==oid)
    if not len(fi):continue
    for side in np.unique(axis_sign[fi]):
        ix=fi[axis_sign[fi]==side]
        dim=(side//2+1)%3,(side//2+2)%3
        coords=tri[ix][:,:,dim]
        low=coords.min(axis=(0,1));span=np.maximum(coords.max(axis=(0,1))-low,1e-7)
        # Prevent a near-camera triangle clipped by the viewport from consuming a whole sheet.
        density=np.sqrt(max(24,projected[oid])*1.55/max(area[fi].sum()*.23,1e-12))
        wh=np.clip(np.ceil(span*density),3,1020).astype(int)
        charts.append((oid,ix,(coords-low)/span,wh))
total=sum(np.prod(wh+6) for _,_,_,wh in charts)
scale=min(1,np.sqrt(13e6/max(total,1)))
charts.sort(key=lambda c: -c[3][1])
layouts=[];x=y=row=page=0
for oid,ix,uv,wh in charts:
    w,h=np.maximum(3,np.ceil(wh*scale).astype(int))+6
    if x+w>page_size:x=0;y+=row;row=0
    if y+h>page_size:page+=1;x=y=row=0
    layouts.append((page,x,y,w,h))
    x+=w;row=max(row,h)
print("UV sheets",page+1,"density scale",scale,flush=True)

@njit
def paint(f,positions,normals,plane,owner,object_moving,matrices,origins,images,depth,visibility,ismoving,iswarm,isdetail,off_index,w,h):
    rgb=np.zeros((h,w,3),np.uint8);lit=np.zeros_like(rgb);valid=np.zeros((h,w),np.bool_)
    for j in range(len(f)):
        a,b,c=plane[j,0],plane[j,1],plane[j,2]
        det=(b[0]-a[0])*(c[1]-a[1])-(b[1]-a[1])*(c[0]-a[0])
        if abs(det)<1e-12:continue
        for y in range(max(0,int(np.floor(min(a[1],b[1],c[1])))),min(h-1,int(np.ceil(max(a[1],b[1],c[1]))))+1):
            for x in range(max(0,int(np.floor(min(a[0],b[0],c[0])))),min(w-1,int(np.ceil(max(a[0],b[0],c[0]))))+1):
                u=((x-a[0])*(c[1]-a[1])-(y-a[1])*(c[0]-a[0]))/det
                v=((b[0]-a[0])*(y-a[1])-(b[1]-a[1])*(x-a[0]))/det
                if min(u,v,1-u-v)<-.001:continue
                p=positions[j,0]*(1-u-v)+positions[j,1]*u+positions[j,2]*v
                best=0.;warm_x=warm_y=-1;wk=-1
                for k in range(len(matrices)):
                    if object_moving and not ismoving[k]:continue
                    m=matrices[k]
                    ww=m[3,0]*p[0]+m[3,1]*p[1]+m[3,2]*p[2]+m[3,3]
                    if ww<=.01:continue
                    sx=((m[0,0]*p[0]+m[0,1]*p[1]+m[0,2]*p[2]+m[0,3])/ww+1)*images.shape[2]*.5-.5
                    sy=(1-(m[1,0]*p[0]+m[1,1]*p[1]+m[1,2]*p[2]+m[1,3])/ww)*images.shape[1]*.5-.5
                    px=int(np.floor(sx+.5));py=int(np.floor(sy+.5))
                    if px<0 or py<0 or px>=images.shape[2] or py>=images.shape[1]:continue
                    # Permit subpixel triangles to sample a neighbouring pixel of the same object.
                    dist=100.;bx=by=-1
                    for dy,dx in ((0,0),(0,1),(0,-1),(1,0),(-1,0)):
                        xx=px+dx;yy=py+dy
                        if xx<0 or yy<0 or xx>=images.shape[2] or yy>=images.shape[1]:continue
                        if visibility[k,yy,xx]!=owner:continue
                        err=abs(depth[k,yy,xx]*ww-1)
                        if err>max(.012,.002/ww):continue
                        diff=dx*dx+dy*dy+err
                        if diff<dist:dist=diff;bx=xx;by=yy
                    if bx<0:continue
                    ray=origins[k]-p
                    facing=abs(np.dot(normals[j],ray))/max(np.sqrt(np.dot(ray,ray)),1e-8)
                    score=(.03+facing)/(ww*(1+dist))
                    if not object_moving and ismoving[k]:score*=.35
                    if iswarm[k]:
                        warm_x=bx;warm_y=by;wk=k
                    elif score>best:
                        best=score;rgb[y,x]=images[k,by,bx]
                        if isdetail[k]:
                            ix,iy=int(np.floor(sx)),int(np.floor(sy))
                            if (0<=ix<images.shape[2]-1 and 0<=iy<images.shape[1]-1 and
                                np.all(visibility[k,iy:iy+2,ix:ix+2]==owner)):
                                dx,dy=sx-ix,sy-iy
                                top=(1-dx)*images[k,iy,ix]+dx*images[k,iy,ix+1]
                                row=(1-dx)*images[k,iy+1,ix]+dx*images[k,iy+1,ix+1]
                                rgb[y,x]=np.rint((1-dy)*top+dy*row)
                if best>0:
                    valid[y,x]=True
                    lit[y,x]=rgb[y,x]
                    if wk>=0:
                        for channel in range(3):
                            off=float(images[off_index,warm_y,warm_x,channel])/255
                            on=float(images[wk,warm_y,warm_x,channel])/255
                            value=(float(rgb[y,x,channel])/255)**2.2+on**2.2-off**2.2
                            lit[y,x,channel]=round(255*min(1.,max(0.,value)**(1/2.2)))
    return rgb,lit,valid

origins=[]
for m in matrices:
    # camera centre is the homogeneous nullspace of rows x,y,w
    p=np.linalg.svd(m[[0,1,3]])[2][-1];origins.append(p[:3]/p[3])
origins=np.array(origins)
chair_views = (matrices[moving], origins[moving], chair_samples, depths[moving], vis[moving], moving[moving], warm[moving],detail[moving])
chair_charts = []
atlases=np.zeros((page+1,page_size,page_size,3),np.uint8);warm_atlas=atlases.copy()
faceuv=np.zeros((len(faces),3,2),np.float32);pages=np.zeros(len(faces),np.int32)
palette=np.asarray(np.clip(np.maximum(data["colors"],0)**(1/2.2)*105,5,130),np.uint8)
fallbacks={}
board=np.zeros(len(objs),dtype=bool)
off_index=next(k for k,v in enumerate(views) if v["name"]=="camera-achievements-end")
for k in range(len(views)):
    for oid in np.unique(vis[k][::10,::10]):
        if oid<0:continue
        yy,xx=np.where(vis[k][::10,::10]==oid)
        if len(xx)>2:fallbacks.setdefault(oid,[]).append(np.median(samples[k,yy*10,xx*10],axis=0))
for (oid,ix,uv,_),(pg,x,y,w,h) in zip(charts,layouts):
    pixels=uv*np.array([w-7,h-7])+3
    rgb,lit,mask=paint(ix,tri[ix].astype(np.float64),normal[ix].astype(np.float64),pixels.astype(np.float64),oid,group[oid],
        matrices,origins,samples,depths,vis,moving,warm,detail,off_index,w,h)
    if mask.any():
        indices=distance_transform_edt(~mask,return_distances=False,return_indices=True)
        rgb=rgb[tuple(indices)];lit=lit[tuple(indices)]
    else:
        rgb[:]=np.median(fallbacks[oid],axis=0) if oid in fallbacks else palette[materials[ix[0]]]
        lit[:]=rgb
    atlases[pg,y:y+h,x:x+w]=rgb
    warm_atlas[pg,y:y+h,x:x+w]=lit
    if np.any(np.abs(rgb.astype(np.int16)-lit)>3):board[oid]=True
    faceuv[ix]=(pixels+np.array([x+.5,y+.5]))/page_size
    pages[ix]=pg
    if objs[oid]["group"] in ("seat","back"):
        dark,_,valid=paint(ix,tri[ix].astype(np.float64),normal[ix].astype(np.float64),pixels.astype(np.float64),
                           oid,True,*chair_views,0,w,h)
        if valid.any():
            nearest=distance_transform_edt(~valid,return_distances=False,return_indices=True)
            dark=dark[tuple(nearest)]
        else:
            dark=(rgb*.78).astype(np.uint8)
        chair_charts.append((ix,uv,Image.fromarray(dark[3:h-3,3:w-3])))
for n,img in enumerate(atlases):
    Image.fromarray(img).save(out/f"surface-{n}.webp",quality=95,method=4)
# Store the local warm-light variation only on pages with affected board surfaces.
lit_pages=sorted(set(pages[board[owners]].tolist()))
for n in lit_pages:
    Image.fromarray(warm_atlas[n]).save(out/f"board-light-{n}.webp",quality=95,method=4)
# Only the chair samples a second paint state. Give it its own compact UV
# sheet instead of allocating a second full room atlas for each occupied page.
chair_size=1024
def chair_layout(scale):
    slots=[];x=y=row=0
    for _,_,img in chair_charts:
        w,h=[max(2,round(v*scale)) for v in img.size]
        if w+6>chair_size: return None
        if x+w+6>chair_size: x=0;y+=row;row=0
        if y+h+6>chair_size: return None
        slots.append((x,y,w,h))
        x+=w+6;row=max(row,h+6)
    return slots
chair_charts.sort(key=lambda chart:-chart[2].height)
scale=1.
while (slots:=chair_layout(scale)) is None: scale*=.9
chair_map=np.zeros((chair_size,chair_size,3),np.uint8)
chair_uv=np.zeros_like(faceuv)
for (ix,chart,img),(x,y,w,h) in zip(chair_charts,slots):
    tile=np.asarray(img.resize((w,h),Image.Resampling.LANCZOS))
    chair_map[y:y+h+6,x:x+w+6]=np.pad(tile,((3,3),(3,3),(0,0)),mode="edge")
    chair_uv[ix]=(chart*np.array([w-1,h-1])+[x+3.5,y+3.5])/chair_size
Image.fromarray(chair_map).save(out/"chair-shadow.webp",quality=95,method=4)
np.savez(work/"surface-uv.npz",uv=faceuv,pages=pages,board=board,lit_pages=lit_pages,chair_uv=chair_uv)
print("UV bake complete",len(charts),"charts",flush=True)

# Keep the window's perspective. Reconstruct outdoor surfaces at the depth of the actual
# city meshes; distant sky samples can share a coarse grid. No camera uniforms at runtime.
exterior=json.loads((work/"exterior.json").read_text("utf8"))
cityfaces=faces[outside[owners]];cityids=owners[outside[owners]]
for k,matrix in enumerate(exterior["matrices"]):
    matrix=np.array(matrix)
    img=Image.open(work/f"exterior-{k}.png").convert("RGB"); size=img.width
    d,ids=depth_buffer(verts,cityfaces,cityids,np.ones(len(objs),bool),matrix,size,size)
    near=np.count_nonzero(d>1/2000)
    step=8 if near>500 else 64
    coords=np.linspace(0,size,size//step+1)
    xx,yy=np.meshgrid(coords,coords)
    distance=1/np.maximum(d[np.minimum(yy.astype(int),size-1),np.minimum(xx.astype(int),size-1)],1/4000)
    ndc=np.stack((2*xx/size-1,1-2*yy/size,np.zeros_like(xx),np.ones_like(xx)),axis=-1)
    p=ndc@np.linalg.inv(matrix).T;p=p[:,:,:3]/p[:,:,3:]
    origin=np.array(exterior["origin"])
    rays=p-origin
    rays/=np.sum(rays*matrix[3,:3],axis=2)[:,:,None]
    gv=origin+rays*distance[:,:,None]
    grid=np.arange(xx.size).reshape(xx.shape)
    a,b,c,e=[v.ravel() for v in (grid[:-1,:-1],grid[:-1,1:],grid[1:,:-1],grid[1:,1:])]
    gf=np.vstack((np.stack((a,c,b),axis=1),np.stack((b,c,e),axis=1)))
    np.savez(work/f"outside-{k}.npz",v=gv.reshape(-1,3),f=gf,uv=np.stack((xx/size,yy/size),axis=-1).reshape(-1,2))
    if near<=500:img=img.resize((384,384),Image.Resampling.LANCZOS)
    img.save(out/f"outside-{k}.webp",quality=94,method=4)
