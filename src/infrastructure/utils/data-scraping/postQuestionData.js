import generatedContent from './data/modifiedFinalData.json' with { type: 'json' };
import scrapedContent from './data/data1.json' with { type: 'json' }

const post = async (problem) => {
  console.log(problem.title)
  const myHeaders = new Headers();
  myHeaders.append("X-CSRF-Protection", "1");
  myHeaders.append("Origin", "http://localhost:5173");
  myHeaders.append("Cookie", "__Host-mcpjam_guest_session=j0FH0qsaviT3zIm8NdwPDWcQ70KAA_HKob1vh-JpGkU; algosense_session.0=eyJhbGciOiJkaXIiLCJlbmMiOiJBMjU2R0NNIiwiaWF0IjoxNzk0MjgwNzAzLCJ1YXQiOjE3OTQyODA3NTcsImV4cCI6MTc5NDM2NzE1N30..fIhlyko2QwrY9jgQ._kHWyMDNIG755zbQzJwMFitqgNFWgfBY9algo_NwofXJ1dKgBALK7gn8zXRaGwgoVZiOVDwxEM16Y1FHf-F0HwdWe6tX-6deMJbmgIJmJwcAP5NNYTTQ1Bx3ij-vImK8t6fZA5Gn1o4BehDIP8n0QajeK_PwaEQcRoUNH2lyBjpZvsNI1OyLg43pfoWIMbdCE9z3SrPlEvTFOAqQ2hiVSsA3l5zBSt4wtmRLLtMVbOQLdotNoYaAGQRVRqZz2B4ZKyakiENLxojH-guIFSDhDkNUVF_bi9nl7bTxEfUkUPb8AIpZKnLU8DGVlyvSFlUm9BSYhJ-PFMDjQKdlmUotc75IuqQxxkdoWMv9-kRcjQZXgBv4MIo7GRp-L9FX-624l4I4HbHLF4lV9jxmJlZx39oSxVSVPycXdU4VA6pFUUfYdK-Ms5N16nITZEyr2Keo6FS8Lp7hawLd4psL8w0Kes36Qvb_Ms6xdrjsiXv7WMGlxZVuIHiSTQGLnyCDc19bLP4wf5wO1xEWmPHwXYUMVUTKeXKRgS-KLZA00K95f_7AVVTOYAxOn7dOdnKHvFrID265I_kiEP8V-DjijiJQBV3dhHZCuPXwnpjvA0VLkyg1P6hdLF7I1NZtNJTI5FqvrpznmZxTyKnwv5kOlJUeFz85Ic9825IG8hd8UZAiSvoGXPZEWYIBoRI3IUsYhsKZBhc9x7YJ00-diJEMh_tYl7MZWRKg1zdUC4mYh9iXiOBvCTSmntwfkvLIuO5mlXe40XThI5J20pa8SbQSCTkJXSfRZTroWl6TeL4BOdYZCq3lGVQozpckvnWf6H8JOzFtvMlG1GfoOcRNgo_l4blLJ_y_wOvw_VjwlOR3Vu01juPmmiSmWiDmwdCrKYge2gt6QCn97Tg8G5ALbHbk12oxL1Js8bN9du6owRc807MBS6xFeuc_hVw3YdeCL1IMZBC4BV2r1RcPk5ITPzle77-hyBZA4CMMAxIp0bG8WZp-jSH6SD8ob-xAVjoUDLyrI95ENMyiMw9eiIRVNu-sSy5_W5kMJhooKgNb9rRhCl-oumhh2UA0fruf6O9iPTAtsHjbtHcWWoTNR1dQ8U-2G1sCU-JnATeJNJQ98pN1Uev1z59Y81vJRy90vE18P7c628bzq9pVs3TWnVRQam47aS0-Hbho3fKGwRY217IrbQeB90OmUry_DqZl84gUK3Q1hnCiFv4K0tTy1i-3_bU-eazz_nDj0KBjVcNdqLeLqRiID_eRAhDGRRj8nbejozNKN9E-2t6WtFE2juT8wOdpR1yQsR-eYWjY3e_LWG9CqL-yvXWviEVNnn_irV_dWc6L01NzRWcUoi0wWKqb6Pj2V6asbvXdGIgjtOee6SkBrDyrYxi89isj8FYMCScvthWNJTU4oAEbFXoRVe8iniBgXlSO6mPzftgxCkegVJSEimMQItPd2eDLiy67IMM5FHM1EIbmitBH-Gv0avIrR3iTpO16REitgdCBAhNOx6AGw9wS9h3xm5STjjG83LpGf2X3DpTrpWxBJ6yfGOyN1EnCRJzBR6s8FxjvEHZtltYjZ1fFbOa1K5d6LIB-MRDARPEEWORKZPa0NlG3A1Vx4dW3XYUj6qp1_uLHIryAm230Kts5l0qBrvNeyqpzrqGCnRsnwob0Zbv8b-IJTuTNz-G16TP-j9PQbBTE1LZ2U6ckTLLprEToZYhGMJe35_NthHeIfuFl-wYQ5pZHhb05PUd-zb8e22ePXtiEvxyKjIzUQnpczmspnT3P498-ePraFU9ioSE1S0Ep8xUOpp4JO3wh1hSaGIbvzrQVEgkeYjfMA8giqYopjGUCIUrMRe6bONL4_02amJqbpajwzV1htX7uHZAlfUCeyF-T7WgChj5XFDXlfv5wShBK5GS9PwL3CxITyVCfVYl0DVP59pP7t32BhDK2Q5oNf0ay0tCX4g4k7QAThhkfUZVWY7YG08T-Nz3wvIQ4My0wuNBLzSnnUjyBVwZUmUCJSwlrrUBAGZOJqpW0JKdSrtHk5FBmYTeRV87km9ZW4TYHPjohfmy_yzQo1xceZi7s4Wd6-Mg8x-uh1F1KVIqoXSSzsOmBXZGf94VDIZ-Zac7hZw565l25aUgEc1U5vwQbHvt_lHj8SqfdCUz-c5nekMiVD4PEVwWexU_YkRoUWw3O11TQDe6NpPgaYh7EDQKDRhQieQKDwBjZPFp_G8Uy7T3QSnIaZ3j2bou3MoYEBDAGzaIbJy0-4gZfWHgA_ujipG0Kcwg5wAUTC05LUK6_jQJ6-cloRe3HXwFD3VXwbv_r9eArPaBG80ISQDpKXLVkx8eSOtbIeWGhvtT1BIIqUv3Pqr_jue-wi06Czx0fWWAwwOV9m143VWcoYBkhA2bowy9XLCLwWx1lnnukq0dmJ7ZSq9myuNxPlqz_wKd7RFCwcNgjF-S5ZKaauq7xO4MAa8Wy9imaPbFYkH9xkQy3B-Hv4h4tmUiI4y_oHgtsAmLBuG3E9WWgnJZcPfMJhFi56lomdIMLVdRJORKGfY-UMUiFKxWdfXfnlHz-z79iMjsSRVOUpUYZG-kDaYFPnuENYMysKEHNuVbtShLcfyQBrzBkLKbkPAftuYLoqlZT0zXBNBgWx04fWQ_41qe0rPgOTmvRt6jlFdQFJZI65JXYz27nxS2uo81JGacD3SgexzMW9mUYa72mudKY7h8bvFOuo-L1SFKlzOnrrBP6y1JuXqME6NBV73ag5i46q0oQePnPVdngeS_hSlg3MbxVTeRjKKAl2uNJDpv8FN8IfZ5QUrB6d3k2D4Ou-lfKeNGU4wlOknfaTv9WWlpsb7GEhbIsmfwGjpXJsv-gGTPqHPXu3lo0XnTLYx_KPXFHcPshmfNnh1_xl2hmzSxwFeiOyDhBJZBi8ki5tyNryFA_YoB_I1Y3gmI39WyILz8qLquxZdqlifb5j7PliVajoVfKYuKBba1AzI7OJx4k3Pep_TKGs70AoKxwr2UA6aZKuzD_F8J3PGm1WPlhZpM_2OjzXrHNGdtl6QMreYGuUpVMSyVrL6fU0DeXR-NU82oYmOW_PFpUrzOGSqeWew7EDl-Ph2jHAs8z_-25lt-yJbanSirmEHG-gK7ITR8xMwQQ0OfDB96cN4KE8HJh0-_tNe67bVv5eAnA5zvAAQFAP4pWy7g-LtLMhIcHacbqO4bXo1MFwAd1bFbKQHjpNaH5bLa3_curQNOOlYWTSRi41Y_rmwWeWX4_Mljntl3GJKzm6XlDqO69HdDdWGBEPSBMkMKt9buYXx91xo2prtB8KVtOr4IvnKnhE2x7n5t-z5AJJIomRwdnB7Z6W2nw1FydTP69bo-u_MS6BwjN4YyEseQkUnoT01xZCVt4HtVQoK_8Kb4hjlPC_GcfbJAyIf_dJnv9rXc63w64wU74WeQpAjnkRXumIPBOdIDFOl9uCrxU_3cbcmYsyvo6UxruM7AuxnqArXQ6ZbEosJ3aRkKlbQ0w0ghI8eP0R0GzXMOG7E0WfnKWVsK7J4x1x9PjHjZ_2-EUaAsh3DwZ1JoBRTPp9kzVYhUrkLoQxY6gntsQsBsutDPUsgBgh0B6OsO8erPgPaakmk_I6_krbVQpl5ny1lP-_IrZkPBRt7VnzgNDsM6tLv_imQBrIdWyd6noqm7zivMYIYYf5k_zk_nsfTx6yiwXH5rHqm9rH9nWmawQubPjbtWBP37svtqmi22ZUkl4TJnxa26S9Sydcqa_gIg6IuApyHnQOojHMwmcDdaaT6PvZoj_el-lWX3MMObCkiEkkaNIytgnEBvZh1z8QhXxLYYQdD8EVp2T8BEVsG5O0tykvHC8yDMv_9e949Wwztah4ieHr74VL2FITXsFSF6Bkla; algosense_session.1=6exb7cJh4DchPFQRHMQp368R8AtDet5u2pg3HDfspQfW6Jz0-UzThoK-Ut4v53c65ToCSCRb9zQUJ1XfW8MfwxYgxFg_a6L1UQ7Znj-1ySpx1eU9_y7DPGg_U1jiazzwshtWhHyF7ehP8BVJWKC7tQZugtYnzxj5s-NC5OOpqkUq3GUocApQ__1l361keErSu.F-d9NgnR6zCe-U6X9HtobQ; mcpjam_guest_session=j0FH0qsaviT3zIm8NdwPDWcQ70KAA_HKob1vh-JpGkU; ph_phc_dTOPniyUNU2kD8Jx8yHMXSqiZHM8I91uWopTMX6EBE9_posthog=%7B%22%24device_id%22%3A%2201a0b4a5-6746-765c-8c9b-7a08a0bf754f%22%2C%22distinct_id%22%3A%222ed33786-0ba3-42b3-bf84-154400a05255%22%2C%22%24sesid%22%3A%5B1789740220997%2C%2201a0b4d4-8246-7e31-974f-e52a08ae681e%22%2C1789740220997%5D%2C%22%24epp%22%3Atrue%2C%22%24initial_person_info%22%3A%7B%22r%22%3A%22%24direct%22%2C%22u%22%3A%22http%3A%2F%2Flocalhost%3A6274%2Fplayground%22%7D%2C%22%24user_state%22%3A%22identified%22%7D");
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




for (const genObj of generatedContent) {
  for (const scrapedObj of scrapedContent) {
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
      // await post(problem)
    }
  }

}




