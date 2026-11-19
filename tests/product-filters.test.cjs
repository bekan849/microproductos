const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const ts=require('typescript');
require.extensions['.ts']=(mod,file)=>mod._compile(ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020,esModuleInterop:true}}).outputText,file);
process.env.SUPABASE_URL='https://example.invalid';process.env.SUPABASE_SERVICE_ROLE_KEY='qa-only';process.env.JWT_SECRET='qa-only-secret';
require('dotenv').config=()=>({parsed:{}});
const {supabaseSystem}=require('../src/lib/supabase.ts');
const {empresaContext}=require('../src/lib/empresa-context.ts');
const {listarProductos}=require('../src/services/producto.service.ts');
const {getProductos}=require('../src/controllers/producto.controller.ts');
let calls=[];
const rows=[
 {idempresa:'a',idproducto:'1',marca_nombre:'INDUMA',categoria_nombre:'Casco',precioventa:0,estado:'ACTIVO'},
 {idempresa:'a',idproducto:'2',marca_nombre:'INDUMA',categoria_nombre:'Casco',precioventa:200,estado:'ACTIVO'},
 {idempresa:'a',idproducto:'3',marca_nombre:'INDUMA',categoria_nombre:'Casco',precioventa:250,estado:'ACTIVO'},
 {idempresa:'b',idproducto:'4',marca_nombre:'INDUMA',categoria_nombre:'Casco',precioventa:220,estado:'ACTIVO'},
 {idempresa:'a',idproducto:'5',marca_nombre:'OTRA',categoria_nombre:'Casco',precioventa:220,estado:'INACTIVO'},
];
supabaseSystem.from=()=>{
 let data=rows.slice(),start=0,end=99;
 const q={select(){return q},order(){return q},range(a,b){start=a;end=b;return q},
 eq(k,v){calls.push(['eq',k,v]);data=data.filter(r=>r[k]===v);return q},
 gte(k,v){data=data.filter(r=>r[k]>=v);return q},lte(k,v){data=data.filter(r=>r[k]<=v);return q},
 ilike(k,v){calls.push(['ilike',k,v]);data=data.filter(r=>r[k].toLowerCase().includes(v.slice(1,-1).toLowerCase()));return q},
 then(resolve,reject){return Promise.resolve({data:data.slice(start,end+1),count:data.length,error:null}).then(resolve,reject)}};
 return q;
};
const run=fn=>empresaContext.run({idempresa:'a',idusuario:'u',permisos:[]},fn);
test('Combina marca, categoría, precios y estado antes de paginar, conservando empresa',async()=>run(async()=>{
 const result=await listarProductos({marca:'ind',categoria:'cas',precioMin:200,precioMax:250,estado:'ACTIVO',page:2,limit:1});
 assert.equal(result.total,2);assert.equal(result.totalPages,2);assert.equal(result.data[0].idproducto,'3');
 assert.ok(calls.some(c=>c[1]==='idempresa'&&c[2]==='a'));
 assert.equal((await listarProductos({precioMin:0,precioMax:0})).data[0].idproducto,'1');
 assert.equal((await listarProductos({marca:'inexistente'})).total,0);
 assert.equal((await listarProductos({estado:'INACTIVO'})).total,1);
}));
test('Rechaza rangos negativos, no numéricos o invertidos',async()=>{
 for(const query of [{precioMin:-1},{precioMax:NaN},{precioMax:Infinity},{precioMin:10,precioMax:5}]) await assert.rejects(()=>listarProductos(query),/precio/i);
});
test('Escapa comodines escritos en marca y categoría',async()=>run(async()=>{
 calls=[];await listarProductos({marca:'100%_'});
 assert.ok(calls.some(c=>c[2]==='%100\\%\\_%'));
}));
test('Controlador devuelve 400 para parámetros vacíos, repetidos o inválidos',async()=>{
 for(const precioMax of ['', ['10','20'], 'abc', '-1']) {
  let status;const res={status(code){status=code;return this},json(data){return data}};
  const result=await getProductos({query:{precioMax}},res);
  assert.equal(status,400);assert.equal(result.ok,false);
 }
});
