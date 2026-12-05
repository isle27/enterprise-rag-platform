import { expect, test } from '@playwright/test';

test('real sign-in screen validates required fields and switches appearance', async ({page})=>{
  await page.route('**/api/me',route=>route.fulfill({status:401,json:{detail:'Sign in'}}));
  await page.route('**/api/health',route=>route.fulfill({json:{database:false,generation:false,models:[]}}));
  await page.goto('/');
  await expect(page.getByRole('heading',{name:'Sign in to Citeframe'})).toBeVisible();
  await page.getByRole('button',{name:'Sign in',exact:true}).click();
  expect(await page.locator('form').evaluate(form=>(form as HTMLFormElement).checkValidity())).toBe(false);
  await page.getByRole('button',{name:'Switch appearance'}).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme','dark');
  await page.getByRole('button',{name:'Create an account'}).click();
  await expect(page.getByRole('heading',{name:'Create your account'})).toBeVisible();
});

for(const width of [1440,1024,768,390]){
  test(`workspace navigation and empty states at ${width}px`,async({page})=>{
    await page.setViewportSize({width,height:900});
    await page.route('**/api/**',route=>{
      const path=new URL(route.request().url()).pathname;
      const data:Record<string,unknown>={
        '/api/me':{email:'browser-test@example.com'},
        '/api/preferences':{theme:'light',model:null,prompt_version:1,temperature:.1,max_tokens:512},
        '/api/health':{database:false,generation:false,models:[],embedding_model:'nomic-embed-text:latest'},
        '/api/overview':{totals:{knowledge_bases:0,documents:0,indexed:0,chunks:0,conversations:0,queries:0,latency_ms:null},
          ingestion:[],activity:[],evaluation:[]},
      };
      return route.fulfill({json:data[path]??[]});
    });
    await page.goto('/');
    await expect(page.getByRole('heading',{name:'Overview'})).toBeVisible();
    await expect(page.getByText('No documents yet')).toBeVisible();
    if (width === 1440 || width === 390) await page.screenshot({path:test.info().outputPath('overview.png'),fullPage:true});
    if(width<760)await page.getByRole('button',{name:'Open navigation'}).click();
    await page.getByRole('navigation').getByRole('link',{name:'Documents',exact:true}).click();
    await expect(page.getByRole('heading',{name:'Documents',exact:true})).toBeVisible();
    await expect(page.getByText('No matching documents')).toBeVisible();
    expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    if(width<760)await page.getByRole('button',{name:'Open navigation'}).click();
    await page.getByRole('navigation').getByRole('link',{name:'Settings',exact:true}).click();
    await expect(page.getByRole('button',{name:'Save preferences'})).toBeVisible();
  });
}
