const test=require('node:test');
const assert=require('node:assert/strict');
const handle=require('../src/middlewares/error.middleware');
test('registration and plan validation return their intended status without exposing database errors',()=>{
 const run=error=>{let status,body;handle(error,{originalUrl:'/api/signup',method:'POST'},{status(n){status=n;return this;},json(value){body=value;}},()=>{});return {status,body};};
 for(const status of [400,403,409,503])assert.deepEqual(run(Object.assign(new Error('Please confirm the current terms.'),{status})),{status,body:{success:false,message:'Please confirm the current terms.'}});
 assert.deepEqual(run(new Error('database details must not be returned')),{status:500,body:{success:false,message:'Internal server error'}});
});
