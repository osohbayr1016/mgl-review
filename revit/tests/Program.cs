using System;
using System.Net.Http;
using System.Threading.Tasks;
using MglReviewBridge;

const string origin = "https://mgl-review.pages.dev";
const string uid = "11111111-2222-3333-4444-555555555555-";
string model = new string('a', 64);
string target = model + "|" + uid + "00000001|" + uid + "0000000000000002";
string sheet = model + "|" + uid + "00000003";
string locate = "locate|" + sheet + "|";
if (!SheetPoint.Map(-2, -1, 4, 3, 250000, 750000, 150000, out var u, out var v)
    || u != -0.5 || v != 0 || SheetPoint.Map(0, 0, 1, 1, 0, 0, 150000, out _, out _))
    throw new Exception("Sheet mapping");
int calls = 0;
string Navigate(string message)
{
    calls++;
    if (message == "selection") return target;
    if (message == "model") return model;
    if (message == "sheets") return "sheets|" + model + "\n" + uid + "00000003|A-101|Roof|1";
    if (message.StartsWith(locate)) return "matches\nview|" + uid + "00000001|Plan\nelement|" +
        target.Substring(65) + "|Railing";
    if (message == "view|" + sheet) return "opened";
    if (message != "open|" + target) throw new Exception("Wrong model or element");
    return "opened";
}
var clock = DateTime.UtcNow;
var sync = new SyncSession(()=>clock);
using var server = new Endpoint(47824, s=>Task.FromResult(Navigate(s)), true, sync);
using var client = new HttpClient(new HttpClientHandler { UseProxy = false });
async Task Expect(int code, string site, string message, string expected = "", bool header = true, bool desktop = false)
{
    var preflight = message == "OPTIONS";
    using var req = new HttpRequestMessage(preflight ? HttpMethod.Options : HttpMethod.Post,
        "http://127.0.0.1:47824/mgl-review/");
    req.Headers.Add("Origin",site);
    if (preflight) req.Headers.Add("Access-Control-Request-Method","POST");
    else req.Content = new StringContent(message);
    if (header) req.Headers.Add("X-MGL-Revit",desktop ? "2" : "1");
    using var res = await client.SendAsync(req);
    if ((int)res.StatusCode != code || await res.Content.ReadAsStringAsync() != expected)
        throw new Exception($"Unexpected response {res.StatusCode}");
    if (code < 300 && !res.Headers.Contains("Access-Control-Allow-Origin")) throw new Exception("CORS");
}
await Expect(403,origin+".invalid","selection");
await Expect(403,origin,"model",header:false);
await Expect(403,"null","OPTIONS");
await Expect(204,origin,"OPTIONS");
await Expect(400,origin,"open|file:///bad");
await Expect(400,origin,"open|"+target+"\n");
await Expect(400,origin,new string('a',201));
await Expect(200,origin,"model",model);
await Expect(200,origin,"selection",target);
await Expect(200,origin,"open|"+target,"opened");
await Expect(400,origin,locate+"1000001|0|150000");
await Expect(400,origin,locate+"0|-1|150000");
await Expect(400,origin,locate+"0|0|0");
await Expect(400,origin,"view|"+sheet+"|0|0|150000");
await Expect(400,origin,"locate|"+sheet);
await Expect(200,origin,"sheets","sheets|" + model + "\n" + uid + "00000003|A-101|Roof|1");
await Expect(200,origin,"view|"+sheet,"opened");
await Expect(200,origin,locate+"1000000|0|150000","matches\nview|" + uid + "00000001|Plan\nelement|" +
    target.Substring(65) + "|Railing");
if (calls != 6) throw new Exception("An invalid request was dispatched");
var key = new string('1',32);
var id = new string('c',32);
var data = id+"|1|2|3|in_progress|1|0|UGxhbg==|RG9vcg==|"+target;
Task Check(string command,string expected,int code=200)=>Expect(code,origin,command,expected,desktop:true);
await Check("pair|"+key+"|123456","closed");
sync.Reset(true);
var pair = "pair|"+key+"|"+sync.Read().Code;
await Expect(403,"null",pair,desktop:true);
await Expect(400,origin,pair);
await Check(pair,"paired");
await Check(pair,"closed");
await Check("sync|"+id+"\n"+data,"expired");
await Check("sync|"+key+"\n"+data,"synced");
await Check("sync|"+key+"\n"+data+"\n"+data,"",400);
await Check("sync|"+key+"\n"+data+"x","",400);
await Check("sync|"+key+"\n"+data.Replace("UGxhbg==","!"),"",400);
var row=sync.Read().Rows[0];
var otherView=Correction.Parse(data.Replace("in_progress|1","approved|0").Replace("00000001|","00000008|"));
if (!row.Assigned || otherView.Assigned || otherView.CanCapture || !otherView.Matches(row.Model,row.Element)
    || row.Matches(new string('f',64),row.Element) || row.Matches(row.Model,null)
    || row.Matches(row.Model,row.View)) throw new Exception("Selection scope");
if (!row.CanCapture || row.Title!="Plan" || row.Instruction!="Door" || !sync.Queue(row,"png") || sync.Queue(row))
    throw new Exception("Unsafe capture");
await Check("poll|"+id,"expired");
await Check("poll|"+key,"photo|"+id+"|1|png");
await Check("poll|"+key,"idle");
await Check("renew|"+key,"synced");
await Check("sync|"+key+"\n","synced");
if(sync.Queue(row)) throw new Exception("Stale request");
await Check("end|"+key,"ended");
await Check("poll|"+key,"expired");
await Check("pair|"+key+"|"+sync.Read().Code,"paired");
await Check("sync|"+key+"\n"+data,"synced");
clock=clock.AddSeconds(121);
await Check("poll|"+key,"expired");
if(sync.Read().Rows!=null || sync.Read().Code==null) throw new Exception("Expired queue retained");
Console.WriteLine("PASS Smart Sync pairing, projection, queue, expiry and malformed input");
Console.WriteLine("PASS bridge HTTP boundary and synthetic selection/open");
if (Array.IndexOf(args,"--serve")>=0)
{
    sync.Reset(true);
    Console.WriteLine("Synthetic PIN "+sync.Read().Code);
    var end=DateTime.UtcNow.AddMinutes(10);
    bool queued=false;
    while(DateTime.UtcNow<end)
    {
        await Task.Delay(300);
        var rows=sync.Read().Rows;
        if(rows==null){queued=false;continue;}
        foreach(var item in rows)
            if(item.Id==id && item.CanCapture && !queued)
                queued=sync.Queue(item,"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=");
    }
}
