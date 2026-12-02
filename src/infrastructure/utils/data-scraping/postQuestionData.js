import generatedContent from './data/modifiedFinalData.json' with { type: 'json' };
import scrapedContent from './data/data1.json' with { type: 'json' }

const post = async (problem) => {
  console.log(problem.title)
  const myHeaders = new Headers();
  myHeaders.append("X-CSRF-Protection", "1");
  myHeaders.append("Origin", "http://localhost:5173");
  myHeaders.append("Cookie", "algosense_session.0=eyJhbGciOiJkaXIiLCJlbmMiOiJBMjU2R0NNIiwiaWF0IjoxNzk2MDYzMjI3LCJ1YXQiOjE3OTYwNjMyMjksImV4cCI6MTc5NjE0OTYyOX0..85EEjOa7hHQImF8z.I696b0ZCMtD83zbqTN44gp8T61WqbrRad0ddE0LeQ8O2RGQfxyd-KzCiEpCcTIHTOTs3FzAYWRFIrhYsZ-PoQMR_UIpEJArtd-6xtYU60mk-pq6ig4dBTZqCSgylUCvTrwbMPcO1ejo_MrS0StyUTgXEBSSZ0ls0qv5-sQaYlENusiPWmAe5Ma-BQ21JlQIiCIPyvS7Mumid2krPXrDXN-Cgbwn0cfI4ysAnlgEbsMqq221BUYxeG1Nur3kryh1l7iZvxMGXpA4msIFt63xU2SzF9wZ0uMJz9F-zC-agjd69IVWo8yCoLHcK6oxLj5rJpWs4JZBqpK2yA7HBCKz4cQgTjten-fTyOZ0uO-y95VHeXfZoXDJ9We9D1UhPl15sr48W1HgoRa5drPkgaCJ3kmwQSMNW4-Mx75Uv8D1RJTTSmCG6KNQPL2ieakY1bgktJxfjMvlszabtl_ksCB_1j8n34y5gX1S-TKMcTu2JGsC_FTalwHT-efN0Mcy-bV_VttdPp7PIrKRq9lfDJVoFb0YR_mpnE7gJT9HihPwAnB7XAZyCdRdKzsV3xDI1q06G1tIM91DLmJYV4AcoCE8enzbS-h_OSFDmtj0n82NMxos_2TJ-yqjCz7jtmSbmlWg5MbaVcb52_F5cPOUtz939is9zY6R00e1j1M42T8QySuVabNJ65RxWaPdBRlYxWt29QgVKRZq5IiqTdhs64NR0BVi581LInV1UwdG-epuXsvPh1RMhR9HcuOSBmuN6XzRF1DsHkhLw7ie_3rh95JRybggNR_psyfvOnNz8BNY3Zr6Fb3sInYxssyLHQq4DfEaifAnP6f87bRyOd1LcomF1tgr7-N3le1PpZF_ZZHptMo0NVaH9kHgNIMysbcWk0dypgyicJoLk_-2njOCNHB9pEeqcovJWzxwxy8McEvM3fjDYfAjNMkC-d5sv695efMx9YvG6oyr-eOc77F-LDgegzgKyEjzIwvlEbbAvy6sBw3QclkALf8C8hIuTmXxZt8tZS8e-0DzeBbVDixLpqn8RKuh6-JUr1qRUUp46lIc5Jx08X0jfs2tiw8T4wWR9uFt-i9V3bN4qF1EFN9ytvgKAw8okPpPEWvprVtSO8pABScRfgnHIRootUeeBGLgZy3iAkoILh0QWfOL2wIvH5ieHPpzhhqXF8g72Z2_EoVjHEuIXBTD5ODjIrwFyfW--ik_04Rfm55UvFKa4beoOfNlXHMMDkOUX0TkhDw8mHLSaMQkTs6R3nyJZDL279s1DZfJwHatoYZMyvifwKiMdwN-oWkJF6uLUMNmZ8xjnvYe_fdKAyA2QBQWyFWoX4QmgtTLcaYWzqvEfWcJeXQvrMxQACKPapvMw_73wE9rFzo9IHgii7p5FClGklaECoKprP85ToBjc-0UHtt1ai8iGrCK05KkYlYoH1mP68A0StIv1k2bYt0SSYuROBh_RxjMVfHdKfl0p5WZ2dSCeDrT_7qkGTkBORw0zFHLbSTveZ-hhqHbsSVhAMhFJ-TQ_mfiq9VEkvR2lvmVXsFTcl76C2ADdR3D8AVNmBeitu33inJcB8kS__6lxItDg0NEptiy5dzteILysPRjzp-4KopmTTb0ZIHtsKS4M-ebcywj05JePUpkhUfrkhSzJ7IbcQQS9H28J8tjW8mOzM_aRy7NbrZvDvDlE665c8ravn3nXJfT0VHk2V-zEK_sbl2_LIWLq67skya7e3fUFsdO8_0Sbl-pAivESejujOrdQJSOMN0tTuz-CBiuBqDSthE4qzTWQV4_WFfjo351fb5tPNJtQid4iefCpXCy2B9Yq_xm8aP5v5e44IICdaEX7gJyxTit9Iiq9vDHk1Q30fdJePjH6mmRp8sS7ByqAsIIBfoGwWs5xLZfK8fHREtUphXCQJkc5obR3K-uqtGS2x-UaNASxMhCkxo1masHfhAycF_5vwR5SpcsFSLgNsLPlJs6laMLzFlglTAZIuLPVda9ewyWfoMqPIlDY06CAlFQUuY0e7Gi1HI4Om5VLWxBBcTDL3qUPWxUhK4VTp4AvbQ-0of00D37s-OmS6s5VoX-owGpubj8YuxVuFWl-hcvulhYdpspNnCKAfbE8LisXg51RN0gmHQ4-LGITQyrCQQDTTwP5gHI6fNsRVr2Bxd0kRa1Q_FZ2Og2NUdT-ipmXV_4IZeiaNBrR-x0MnxSaBdAk4G0v79iyLn1vBcSW5LoZfwVk7BDZPv3OzfoKslY6og2DMOaCNjuRg4oPfXAAWtktx4ozZSRG09r32jZjpbWP-U8o0ydJ8lVPE5f9G-dyaffhLMY0CdJfiPJCrCMsKJQT3Wm_lD9XOrjZVbubIdS0vVxoeyqjbkG2C9EVulZzGGUkRF7xwnwWQ8_Lm0F822u99u2vuwIT0sRdRIzsx4abP6OSMvrpC06yglHxql75G5vFHHHdOoFG9IYf_YHMMMiL8h99Ib44XgTTQTQB0z8RNfGs0d-VY_Ky7rmYQ0DXjigYPnAacpWOrBMfUC8WLGN_tY6KCvlAIQdCzIJpBoiZXDBJ3Ra-STNVF9gjKLqvTHCqB3X2yzV-_S7cQw-qgszu7kTr1nZ4nRr5tG6HvHNZhgyDZiZspbkuJ-CbxvLm1mBYVJN4TO0Li6mpL5HvzQH202pKs7HgG_Fgf45Mi4BGGhm8swIZJA3fUi89yoHG9PvY5hTDxnMhxD1LbPuo8IicJCneFUIat2BYrCx8qrto7L8Sln4EsBcYY8zZ-gyuXhjxA5TrBc8zoEHJVO3VQWrwPEmF1r6lQwS4m5NigH7qd9gDc6Gp3xiAoFrzHsDNsjeC7k2174RwCgbM7Fth_Wif-vcPf1Z3AKx4haRA8l0EOgy-zBSwYZGwREVgUI42UyElFb7VFTR_6lnX3JPxUWJRHVhuO515aLu7-0ERhrBfbLsfTPPvdX7oL5g0Ee2xSl36y-a0ek_9Sv2Bd0vvEu3c8sfgubyWbwBBGFjMZrSZwQ5KFHULMlksrWWllhN0p8PIKxzoXXON2wD9CGcldIodHMBN5Meo_mZo1o3sB2CKbM0l_CCk8OJZ73yhhNTasjJ-zaBzuwGVHwv1ReOOQzC6GNVwNZBHY99nZ2xWz7lRWARojbmH5nmTcLIRtanRJnPxnxMh6-qsb8YLCqNSi-AY8KI6JBj0pSyLBJJNI_o0IpX63GyoshjRt1HhoKZIn_a80ZUAYfrKgvx-GqheGlpUWwcemooHlXJ77Kb9WYLlcspY9YENNMzcwo4R31pIvzehEk7I8Bl1s2iuGZwmSR6NBz0ONT81vItI1Cb9q6wTogtR0Ux70wPijA3OmqnGhNDtZAmy8ITnEevc81hIDvVgRVgAQMUIj73MAlaORcDkabLrm5qecMcuyxy7TqAPz3qr2Mk81KffTp2hthMuMfM9Q5TAkqpTcHTqWs80r7P5R3KtBuL8jfzIdfn28G9oqwN_5m5OBmeJv5kLuqS2f3MFunp7jmiywmxkjRJXpFS0pzKKiCdgeNGDGuTGGE2PbVrHItsJ9QphA6fruH38QqVuOqNWTm1BICBUax5rPzHDvyQGElwQm5Ye47IwPrCICFU5qfjZX-mM8YwI4Yq0PoN13Yy0qpSQQq5w6BTsk7t9a9YYJ5MsYzLboYFLm5W2Mo-oHlDuGUpxwO8nLE49q6GWa54nn6ULT9IMGMuvnWUMMrPF-Pr4FkTyZ9oL2t5Hsr1dC6Qq2swO7eva3A13fIudevH23AtF_0Aw2F8DRQs9pZxY54L74ZmhFkUHV84OfBwANzOoyJpfkM8xfuMXCYxlZCLyPKc_3HDgvm8JfB3s-8MxJw53VDDAhVoqxCUamq53rtkSkiS5j7MqNJjIGvCY1aZb3oq; algosense_session.1=LQJpYF44MA4AFO76qQa2V-pdLCXjb-FeOEY9RXTJAiJQY0QMxeRyOtBbqNfTU4BYV6Qp4GG5pMDIVVXNH1senptXR8NcBwyzwO39H60bf0NSy0m9DSqNNWCebCqQo2Jjxv-aTNtMJHmMP6PERiK1tvtIdUntWXTNRLVTK1NbAxQwwM5oLqtVm4omQhIR76yT_2YY.iImtMX1-i6exQ1GFMfyzzw");
  myHeaders.append("Content-Type", "application/json");

  const requestOptions = {
    method: "POST",
    headers: myHeaders,
    body: JSON.stringify(problem),
  };

  await fetch("http://localhost:3001/admin/problem/create", requestOptions)
    .then((response) => response.text())
    .then((result) => console.log(result))
    .catch((error) => console.error(error));
}


const quest = new Set([
  "Maximize the Number of Partitions After Operations",
  "Modify Graph Edge Weights",
  "Cat and Mouse II",
  "Minimum Reverse Operations",
  "Maximize the Distance Between Points on a Square",
  "Check if an Original String Exists Given Two Encoded Strings",
])

for (const genObj of generatedContent) {
  for (const scrapedObj of scrapedContent) {
    // if (!quest.has(scrapedObj.title)) {
    //   continue
    // }
    if (genObj.problem_slug == scrapedObj.slug) {

      for (const app of genObj.approaches) {
        delete app.cons
        delete app.pros
        delete app.sources
      }
      delete genObj.problem_slug
      delete scrapedObj.topics
      scrapedObj.difficulty = scrapedObj.difficulty.toLowerCase()

      let problem = {
        ...genObj,
        ...scrapedObj
      }
      if (problem.title.includes("Basic Calculator IV")) {
        console.log(JSON.stringify(problem))
      }
      await post(problem)
    }
  }

}
