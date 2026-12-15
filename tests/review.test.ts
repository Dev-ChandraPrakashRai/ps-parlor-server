import {describe,it,expect} from 'vitest';
import {validateReviewUrl,sanitizeFeedback} from '../src/services/review.service';

describe('google review link validation',()=>{
  it('empty link allowed (abhi nahi mila)',()=>{
    expect(validateReviewUrl('')).toBe('');
    expect(validateReviewUrl(undefined)).toBe('');
    expect(validateReviewUrl('   ')).toBe('');
  });
  it('https review short link accepted',()=>{
    expect(validateReviewUrl('https://g.page/r/Cabc123/review')).toBe('https://g.page/r/Cabc123/review');
    expect(validateReviewUrl(' https://maps.app.goo.gl/xyz ')).toBe('https://maps.app.goo.gl/xyz');
  });
  it('http / garbage / javascript rejected',()=>{
    expect(()=>validateReviewUrl('http://g.page/r/x')).toThrowError(/https/);
    expect(()=>validateReviewUrl('not a url')).toThrowError(/https/);
    expect(()=>validateReviewUrl('javascript:alert(1)')).toThrowError(/https/);
  });
});

describe('private feedback sanitize (Google review nahi)',()=>{
  it('stars 1-5 accepted, message/name/phone trimmed',()=>{
    const f=sanitizeFeedback({stars:5,message:'  mast tha  ',name:' Ravi ',phone:'+91 98765-43210'});
    expect(f).toEqual({stars:5,message:'mast tha',name:'Ravi',phone:'+919876543210'});
    expect(sanitizeFeedback({stars:1}).stars).toBe(1);
  });
  it('invalid stars rejected',()=>{
    expect(()=>sanitizeFeedback({stars:0})).toThrowError(/Star/);
    expect(()=>sanitizeFeedback({stars:6})).toThrowError(/Star/);
    expect(()=>sanitizeFeedback({})).toThrowError(/Star/);
  });
  it('long message capped',()=>{
    expect(sanitizeFeedback({stars:3,message:'x'.repeat(5000)}).message.length).toBe(1000);
  });
});
