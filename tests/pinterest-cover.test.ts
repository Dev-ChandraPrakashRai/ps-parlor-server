import {describe,it,expect} from 'vitest';
import {isPinterestPinUrl,extractPinImageFromHtml,resolvePinterestCover,PinterestCoverError} from '../src/services/pinterest-cover.service';

const OG='https://i.pinimg.com/736x/0c/d6/81/0cd681074c0f8fbc6af29c449a8b76e7.jpg';
const PIN_HTML=`<html><head><meta property="og:image" content="${OG}"></head><body>pin</body></html>`;

describe('pinterest pin link pehchan',()=>{
  it('pin page aur pin.it link pehchanta hai',()=>{
    expect(isPinterestPinUrl('https://www.pinterest.com/pin/1062779212079545273/')).toBe(true);
    expect(isPinterestPinUrl('https://in.pinterest.com/pin/1062779212079545273/')).toBe(true);
    expect(isPinterestPinUrl('https://pinterest.co.uk/pin/123--456/')).toBe(true);
    expect(isPinterestPinUrl('https://pin.it/4AbCdEf')).toBe(true);
  });
  it('direct image aur dusri site ko pin nahi manta',()=>{
    expect(isPinterestPinUrl(OG)).toBe(false);
    expect(isPinterestPinUrl('https://example.com/pin/123')).toBe(false);
    expect(isPinterestPinUrl('https://www.pinterest.com/search/pins/?q=gta')).toBe(false);
    expect(isPinterestPinUrl('not a url')).toBe(false);
    expect(isPinterestPinUrl('')).toBe(false);
  });
});

describe('pin page se photo nikalna',()=>{
  it('og:image nikalta hai',()=>{
    expect(extractPinImageFromHtml(PIN_HTML)).toBe(OG);
    expect(extractPinImageFromHtml(`<meta content="${OG}" property="og:image">`)).toBe(OG);
  });
  it('chhota thumbnail 736x ho jata hai, galat host nahi leta',()=>{
    expect(extractPinImageFromHtml('<meta property="og:image" content="https://i.pinimg.com/236x/ab/cd/ef.jpg">'))
      .toBe('https://i.pinimg.com/736x/ab/cd/ef.jpg');
    expect(extractPinImageFromHtml('<meta property="og:image" content="https://evil.example.com/x.jpg">')).toBeNull();
    expect(extractPinImageFromHtml('<html>no image</html>')).toBeNull();
  });
});

describe('resolvePinterestCover',()=>{
  it('pin link se direct image URL deta hai',async()=>{
    const fetchFn=async()=>({ok:true,status:200,headers:{get:()=>null},text:async()=>PIN_HTML});
    await expect(resolvePinterestCover('https://in.pinterest.com/pin/1062779212079545273/',fetchFn as any)).resolves.toBe(OG);
  });
  it('pin.it redirect follow karke photo lata hai',async()=>{
    const fetchFn=async(url:string)=>url.includes('pin.it')
      ? {ok:false,status:302,headers:{get:(h:string)=>h==='location'?'https://www.pinterest.com/pin/123/':null},text:async()=>''}
      : {ok:true,status:200,headers:{get:()=>null},text:async()=>PIN_HTML};
    await expect(resolvePinterestCover('https://pin.it/4AbCdEf',fetchFn as any)).resolves.toBe(OG);
  });
  it('redirect dusri site par jaye to rok deta hai (SSRF nahi)',async()=>{
    const fetchFn=async()=>({ok:false,status:302,headers:{get:()=>'https://169.254.169.254/latest/meta-data/'},text:async()=>''});
    await expect(resolvePinterestCover('https://pin.it/4AbCdEf',fetchFn as any)).rejects.toBeInstanceOf(PinterestCoverError);
  });
  it('galat link / photo na mile to saaf error',async()=>{
    await expect(resolvePinterestCover('https://example.com/pin/1')).rejects.toBeInstanceOf(PinterestCoverError);
    const noImg=async()=>({ok:true,status:200,headers:{get:()=>null},text:async()=>'<html></html>'});
    await expect(resolvePinterestCover('https://www.pinterest.com/pin/123/',noImg as any)).rejects.toBeInstanceOf(PinterestCoverError);
    const gone=async()=>({ok:false,status:404,headers:{get:()=>null},text:async()=>''});
    await expect(resolvePinterestCover('https://www.pinterest.com/pin/123/',gone as any)).rejects.toBeInstanceOf(PinterestCoverError);
  });
});
