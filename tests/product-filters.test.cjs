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
const categories=[
 {idempresa:'a',idcategoria:'p',nombre:'PISTÓN'},
 {idempresa:'a',idcategoria:'ps',nombre:'Pistones'},
 {idempresa:'a',idcategoria:'a',nombre:'Anillas de pistón'},
];
supabaseSystem.from=(table)=>{
 let data=(table==='categorias'?categories:rows).slice(),start=0,end=99;
 const q={select(){return q},order(){return q},range(a,b){start=a;end=b;return q},
 eq(k,v){calls.push(['eq',k,v]);data=data.filter(r=>r[k]===v);return q},
 gte(k,v){data=data.filter(r=>r[k]>=v);return q},lte(k,v){data=data.filter(r=>r[k]<=v);return q},
 in(k,values){data=data.filter(r=>values.includes(r[k]));return q},
 filter(k,op,pattern){
  assert.equal(op,'imatch');
  data=data.filter(r=>new RegExp(pattern,'i').test(r[k]));return q
 },
 or(expression){
  const pattern=JSON.parse(expression.split(',codigoprod.imatch.')[0].slice('nombre.imatch.'.length));
  data=data.filter(r=>['nombre','codigoprod','descripcion','categoria_nombre','marca_nombre']
    .some(k=>new RegExp(pattern,'i').test(r[k]??'')));return q
 },
 ilike(k,v){calls.push(['ilike',k,v]);data=data.filter(r=>table==='categorias'
   ? new RegExp('^'+v.replaceAll('_','.').replaceAll('%','.*')+'$','i').test(r[k])
   : r[k].toLowerCase().includes(v.slice(1,-1).toLowerCase()));return q},
 then(resolve,reject){return Promise.resolve({data:data.slice(start,end+1),count:data.length,error:null}).then(resolve,reject)}};
 return q;
};
const run=fn=>empresaContext.run({idempresa:'a',idusuario:'u',permisos:[]},fn);
test('Busca por categoría completa antes de paginar, sin incluir anillas de pistón',async()=>run(async()=>{
 const size=rows.length;
 try {
  rows.push(...categories.map(c=>({...c,idproducto:c.idcategoria,categoria_nombre:c.nombre,stock:0})));
  for(const filter of [{q:'piston'}]) {
   const result=await listarProductos({...filter,page:2,limit:1});
   assert.equal(result.total,2);
   assert.equal(result.data[0].idproducto,'ps');
   assert.equal(result.data[0].stock,0);
  }
 } finally { rows.length=size; }
}));
test('Combina marca, categoría, precios y estado antes de paginar, conservando empresa',async()=>run(async()=>{
 const result=await listarProductos({marca:'ind',categoria:'casco',precioMin:200,precioMax:250,estado:'ACTIVO',page:2,limit:1});
 assert.equal(result.total,2);assert.equal(result.totalPages,2);assert.equal(result.data[0].idproducto,'3');
 assert.ok(calls.some(c=>c[1]==='idempresa'&&c[2]==='a'));
 assert.equal((await listarProductos({precioMin:0,precioMax:0})).data[0].idproducto,'1');
 assert.equal((await listarProductos({marca:'inexistente'})).total,0);
 assert.equal((await listarProductos({estado:'INACTIVO'})).total,1);
}));
test('Categoría exacta sin tildes y búsqueda flexible combinable con filtros',async()=>run(async()=>{
 const size=rows.length;
 try {
  for(const [nombre,categoria_nombre] of [
   ['Válvulas CG','VALVULAS '],['Retén','RETEN DE VALVULAS'],
   ['Kit de pistón CG','Motor'],['KITPISTON','Motor'],['kit piston','Otros'],['Kit de luces','Motor']
  ]) rows.push({idempresa:'a',nombre,categoria_nombre});
  assert.deepEqual((await listarProductos({categoria:' válvulas '})).data.map(r=>r.nombre),['Válvulas CG']);
  assert.equal((await listarProductos({categoria:'valv'})).total,0);
  for (const q of ['KITPISTON','kit de pistón','kit  piston','kitpistón']) {
   assert.equal((await listarProductos({q})).total,3);
   const result=await listarProductos({q,categoria:'motor',limit:1,page:2});
   assert.equal(result.total,2);
   assert.equal(result.data[0].nombre,'KITPISTON');
  }
  assert.equal((await listarProductos({q:'.*'})).total,0);
 } finally {rows.length=size}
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
