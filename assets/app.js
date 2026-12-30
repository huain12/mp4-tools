(function(){
"use strict";
var root=document.documentElement;
function setTheme(t){root.setAttribute("data-theme",t);try{localStorage.setItem("ff-theme",t)}catch(e){}
  var b=document.getElementById("themeBtn");if(b)b.textContent=t==="dark"?"☀ Light":"🌙 Dark";}
var saved=null;try{saved=localStorage.getItem("ff-theme")}catch(e){}
setTheme(saved||(window.matchMedia&&matchMedia("(prefers-color-scheme: dark)").matches?"dark":"light"));
document.addEventListener("DOMContentLoaded",function(){
  setTheme(root.getAttribute("data-theme")||"light");
  var b=document.getElementById("themeBtn");
  if(b)b.addEventListener("click",function(){setTheme(root.getAttribute("data-theme")==="dark"?"light":"dark")});
  /* Tool search (homepage) */
  var input=document.getElementById("toolSearch");
  if(input){
    var cards=[].slice.call(document.querySelectorAll("[data-search]"));
    var empty=document.getElementById("searchEmpty");
    function filter(){
      var q=input.value.trim().toLowerCase(),shown=0;
      cards.forEach(function(c){var hit=!q||c.getAttribute("data-search").toLowerCase().indexOf(q)>-1;
        c.classList.toggle("hidden",!hit);if(hit)shown++;});
      if(empty)empty.classList.toggle("hidden",shown>0);
    }
    input.addEventListener("input",filter);
    var form=document.getElementById("searchForm");
    if(form)form.addEventListener("submit",function(e){e.preventDefault();filter();
      var first=document.querySelector("[data-search]:not(.hidden)");
      if(first)first.scrollIntoView({behavior:"smooth",block:"center"});});
  }
  /* Recent tools */
  var tool=document.body.getAttribute("data-tool"),title=document.body.getAttribute("data-tool-title");
  var recent=[];try{recent=JSON.parse(localStorage.getItem("ff-recent")||"[]")}catch(e){}
  if(tool&&title){
    recent=recent.filter(function(r){return r.url!==tool});
    recent.unshift({url:tool,title:title});
    recent=recent.slice(0,4);
    try{localStorage.setItem("ff-recent",JSON.stringify(recent))}catch(e){}
  }
  var box=document.getElementById("recentTools");
  if(box){
    if(!recent.length){box.innerHTML='<p style="color:var(--muted)">No tools used yet in this browser. Pick one above and it will show up here next time.</p>';}
    else{box.innerHTML=recent.map(function(r){
      return '<a href="'+r.url+'">'+r.title+'<span>Recently used in this browser</span></a>';}).join("");}
  }
});
})();
