import { expect, test } from '@playwright/test';

test('upload, chat streaming, and evaluation consume their API contracts', async ({page})=>{
  let uploaded = false;
  let chatted = false;
  const base={id:'base',name:'Operations',description:'',documents:0};
  const conversation={id:'chat',title:'What is the capacity?',kb_id:'base'};
  const answer='The capacity is 240 messages. [S1]';
  const source={id:'chunk',document_id:'doc',name:'guide.txt',body:'The capacity is 240 messages.',label:1,cited:true,score:.01};
  const dataset={id:'set',name:'Capacity checks',questions:1};
  await page.route('**/api/**',async route=>{
    const {pathname}=new URL(route.request().url());
    const method=route.request().method();
    const reply=(json:unknown)=>route.fulfill({json});
    const sse=(...events:unknown[])=>route.fulfill({contentType:'text/event-stream',body:events.map(event=>'data: '+JSON.stringify(event)+'\n\n').join('')});
    switch (pathname) {
      case '/api/me': return reply({email:'browser-test@example.com'});
      case '/api/preferences': return reply({theme:'light',model:null,prompt_version:1,temperature:.1,max_tokens:512});
      case '/api/health': return reply({database:true,generation:true,models:['qwen3:4b']});
      case '/api/bases': return reply([base]);
      case '/api/documents': return reply(uploaded?[{id:'doc',kb_id:base.id,base:base.name,name:'guide.txt',size_bytes:30,status:'indexed',progress:100}]:[]);
      case '/api/bases/base/documents':
        expect(route.request().headers()['content-type']).toContain('multipart/form-data');
        uploaded=true;
        return reply([{name:'guide.txt',id:'doc'}]);
      case '/api/conversations': return reply(method==='POST'?conversation:chatted?[conversation]:[]);
      case '/api/conversations/chat':
        return reply({...conversation,messages:chatted?[{id:'question',role:'user',body:conversation.title,sources:[]},
          {id:'message',role:'assistant',body:answer,sources:[source]}]:[]});
      case '/api/conversations/chat/chat':
        expect(route.request().postDataJSON().question).toBe(conversation.title);
        chatted=true;
        return sse({type:'start'},{type:'delta',text:answer},{type:'done'});
      case '/api/datasets': return reply(method==='POST'?dataset:[dataset]);
      case '/api/datasets/set/runs':
        if (method==='POST') {
          expect(route.request().postDataJSON().kb_id).toBe(base.id);
          return sse({type:'start',total:1},{type:'progress',count:1,total:1},{type:'done',id:'run'});
        }
        return reply([]);
      case '/api/runs/run':
        return reply({id:'run',model:'qwen3:4b',status:'completed',created_at:'2026-11-26T12:00:00Z',config:{top_k:6},
          results:[{question:conversation.title,expected:'240 messages',answer,metrics:{recall_at_k:1}}]});
      default: return route.fulfill({status:503,json:{detail:'Unexpected browser test request'}});
    }
  });
  await page.goto('/documents?base=base');
  await page.locator('input[type=file]').setInputFiles({name:'guide.txt',mimeType:'text/plain',buffer:Buffer.from(source.body)});
  await expect(page.getByText('1 queued for indexing.')).toBeVisible();
  await expect(page.getByRole('button',{name:'guide.txt',exact:true})).toBeVisible();
  await page.getByRole('link',{name:'AI Workspace',exact:true}).click();
  await expect(page.getByRole('heading',{name:'AI Workspace'})).toBeVisible();
  await page.getByLabel('Knowledge base',{exact:true}).selectOption(base.id);
  await page.getByRole('textbox',{name:'Message'}).fill(conversation.title);
  await page.getByRole('button',{name:'Send',exact:true}).click();
  await expect(page.getByText(answer,{exact:true})).toBeVisible();
  await page.getByText('Sources and retrieved context (1)').click();
  await expect(page.getByText('[S1] guide.txt · cited')).toBeVisible();
  await page.getByRole('link',{name:'Evaluations',exact:true}).click();
  await page.getByLabel('Dataset',{exact:true}).selectOption(dataset.id);
  await page.getByLabel('Knowledge base',{exact:true}).selectOption(base.id);
  await page.getByRole('button',{name:'Start run'}).click();
  await expect(page.getByRole('heading',{name:'Case results'})).toBeVisible();
  await expect(page.getByRole('link',{name:'Export JSON'})).toBeVisible();
});

test("retrieval ranks and prompt output stay aligned with their API response", async ({ page }) => {
  const base = {id:"base", name:"Operations", description:"", documents:1};
  const source = {id:"chunk",document_id:"doc",name:"guide.txt",body:"The capacity is 240 messages.",
    score:.01,rank:1,ranks:{semantic:{rank:1,score:.84},keyword:{rank:1,score:.74}}};
  await page.route("**/api/**", async route => {
    const path = new URL(route.request().url()).pathname;
    const data:Record<string, unknown> = {
      "/api/me":{email:"browser-test@example.com"},
      "/api/preferences":{theme:"light",model:null,prompt_version:1,temperature:.1,max_tokens:512},
      "/api/health":{database:true,generation:true,models:["qwen3:4b"]},
      "/api/bases":[base],
      "/api/prompts":[{version:1,title:"Grounded answers",instructions:"Cite each piece of evidence."}],
    };
    if (path === "/api/bases/base/retrieve" || path === "/api/bases/base/prompt-preview") {
      expect(route.request().postDataJSON().question).toBe("What is the capacity?");
      return route.fulfill({json:path.endsWith("/retrieve")
        ? {sources:[source],latency_ms:224,request_id:"trace"}
        : {sources:[source],answer:"The capacity is 240 messages.",prompt:[{role:"system",content:"Cite each piece of evidence."}]}});
    }
    return route.fulfill({json:data[path]??[]});
  });
  await page.goto("/retrieval");
  await page.getByRole("heading",{name:"Retrieval Playground"}).waitFor();
  await page.getByLabel("Knowledge base",{exact:true}).selectOption(base.id);
  await page.getByLabel("Question",{exact:true}).fill("What is the capacity?");
  await page.getByRole("button",{name:"Run retrieval"}).click();
  await expect(page.getByRole("heading",{name:"Ranked chunks"})).toBeVisible();
  await page.getByText("#1 guide.txt").click();
  await expect(page.getByText("semantic #1 (0.840)")).toBeVisible();
  await expect(page.getByRole("link",{name:"Open request trace"})).toHaveAttribute("href","/observability/trace");
  await page.getByRole("link",{name:"Prompt Studio",exact:true}).click();
  await page.getByRole("heading",{name:"Prompt Studio"}).waitFor();
  await page.getByLabel("Knowledge base",{exact:true}).selectOption(base.id);
  await page.getByLabel("Question",{exact:true}).fill("What is the capacity?");
  await page.getByRole("button",{name:"Generate output"}).click();
  await expect(page.getByRole("heading",{name:"Version 1 output"})).toBeVisible();
  await page.getByText("Assembled model input").click();
  await expect(page.getByText("Cite each piece of evidence.").last()).toBeVisible();
});
